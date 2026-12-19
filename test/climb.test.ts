import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { parse, register } from '../climb.ts';

test('command boundaries and conservative defaults', () => {
  assert.deepEqual(parse('run').argv,['run','--no-apply','--legs=1']);
  assert.deepEqual(parse('run --legs 3 --apply').argv,['run','--legs=3']);
  assert.ok(parse(`init --eval 'echo "$HOME"' --keep a --min`).argv.includes('--eval=echo "$HOME"'));
  for (const arg of ['run --nc foo','init --cd=elsewhere','run --state-dir x','run --legs --apply',"init 'oops",'run --','run --apply --no-apply']) assert.throws(()=>parse(arg));
});

// Exercise the installed Pi CLI, not a reimplementation of its event stream.
// Only an isolated, synthetic provider is configured, served on loopback.
test('Pi calls bash, checkpoints a record, resumes via referee, and can be stopped', {timeout:60000}, async t => {
  const root = mkdtempSync('/tmp/pi-nc-');
  const cwd = join(root,'project'), agent = join(root,'agent');
  mkdirSync(cwd); mkdirSync(agent);
  const score = join(cwd,'score');
  writeFileSync(score,'100\n');
  let blocked = false, calls = 0, resumed = false, refereed = false, checkpoint = false;
  const server = createServer(async (req,res) => {
    let data = '';
    for await (const bytes of req) data += bytes;
    const { messages, tools } = JSON.parse(data);
    calls++;
    if (blocked) return;
    const judge = !tools?.length;
    const setup = data.includes('nanoclimb_setup.json');
    const hint = judge && data.includes('STRETCH');
    const history = messages.some(m => m.role === 'tool');
    if (judge) refereed = true;
    if (messages.some(m => m.role === 'tool' && JSON.stringify(m).includes('checkpointed'))) checkpoint = true;
    if (history && messages.at(-1).role === 'user') resumed = true;
    // Upstream requires eight tool steps before the two-gate referee is eligible.
    const invoke = !judge && messages.filter(m => m.role === 'tool').length < (setup ? 1 : 8);
    const shell = setup ? `echo '{"goal":"minimize score","keep":["score"],"direction":"minimize"}' > nanoclimb_setup.json; echo 'cat score' > nanoclimb_eval.sh`
      : history ? 'cat score' : 'echo 60 > score && nanoclimb-eval';
    const delta = invoke ? {tool_calls:[{index:0,type:'function',id:`call_${calls}`,function:{name:'bash',arguments:JSON.stringify({command:shell})}}]} :
      {content:hint ? '{"target":45,"direction":"below","hint":"try a change"}' : judge ? '{"plateau_score":10,"decision":"CONTINUE","reason":"test"}' : 'Finished'};
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    function send(delta, finish_reason=null) {
      res.write('data: '+JSON.stringify({id:'chatcmpl-test',object:'chat.completion.chunk',created:1,model:'mock',choices:[{index:0,delta,finish_reason}],usage: {prompt_tokens:6100,completion_tokens:10,total_tokens:6110}})+'\n\n');
    }
    send({role:'assistant'}); send(delta); send({},invoke?'tool_calls':'stop');
    res.end('data: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  writeFileSync(join(agent,'models.json'), JSON.stringify({providers:{loopback:{
    baseUrl:`http://127.0.0.1:${server.address().port}/v1`,api:'openai-completions',apiKey:'fake',
    models:[{id:'mock',name:'Test',contextWindow:100000,maxTokens:1024,cost:{input:10,output:10,cacheRead:0,cacheWrite:0}}]
  }}}));
  let handler, shutdown, resolve, confirm = true;
  register({registerCommand:(_,spec)=>handler=spec.handler,on:(_,cb)=>shutdown=cb,getThinkingLevel:()=> 'off'}, agent);
  t.after(()=>{shutdown();server.closeAllConnections();server.close();rmSync(root,{recursive:true,force:true});});
  const ctx = {cwd,hasUI:true,model:{provider:'loopback',id:'mock',contextWindow:100000},ui:{
    confirm:async()=>confirm, setStatus:()=>{},notify:(msg)=>resolve(msg),
  }};
  function command(s) { return new Promise((ok,fail)=>{resolve=ok;handler(s,ctx).catch(fail);}); }
  const init = "init --keep score --eval 'cat score' --min";
  confirm=false; await handler(init,ctx); confirm=true;
  assert.match(await command(init),/init: done/);
  assert.equal(calls,0);
  assert.match(await command(init),/Plan exists/);
  const msg = await command('run --leg-timeout 25');
  assert.match(msg,/run: done/);
  const state = () => JSON.parse(readFileSync(join(cwd,'.nanoclimb/state.json'),'utf8'));
  assert.equal(state().incumbent_score,60,`${msg} calls=${calls} ${JSON.stringify(state())}`);
  assert.equal(readFileSync(score,'utf8'),'100\n');
  assert.ok(checkpoint, 'bash must discover the nanoclimb-eval shim and receive the checkpoint result');
  assert.equal(Number(state().total_spent_usd),Number((calls*0.0611).toFixed(4)));
  assert.ok(refereed && resumed, `refereed=${refereed} resumed=${resumed} calls=${calls}`);
  assert.match(await command('eval --best'),/"score": 60/);
  assert.match(await command('status'),/100 → 60/);
  blocked=true;
  const request = once(server,'request');
  const running = command('run --no-referee --leg-timeout 20');
  await request;
  await handler('stop',ctx);
  assert.match(await running,/run: stopped/);
  assert.equal(state().incumbent_score,60);

  blocked=false;
  ctx.cwd=join(root,'second');
  mkdirSync(ctx.cwd);
  writeFileSync(join(ctx.cwd,'score'),'200\n');
  assert.match(await command('init "minimize score"'),/init: done/);
  const swarm = await command('run --workers 2 --legs 2 --no-referee --leg-timeout 20 --apply');
  assert.match(swarm,/run: done/);
  assert.equal(readFileSync(join(ctx.cwd,'score'),'utf8').trim(),'60');
  const result = JSON.parse(readFileSync(join(ctx.cwd,'.nanoclimb/state.json'),'utf8'));
  assert.equal(result.completed_legs.length,2);
  assert.deepEqual(result.islands.map(i=>i.legs_completed),[1,1]);
});
