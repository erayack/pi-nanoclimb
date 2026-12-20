import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

export function resolveEngine(): string {
  const require = createRequire(import.meta.url);
  const { nativeHashes, version } = require('./package.json');
  if (!nativeHashes) {
    const local = fileURLToPath(new URL('./engine/target/release/nanoclimb', import.meta.url));
    if (existsSync(local)) return local;
    throw Error(`Missing engine. Run npm run build in ${fileURLToPath(new URL('.', import.meta.url))}`);
  }
  const key = `${process.platform}-${process.arch}`;
  if (!nativeHashes[key]) throw Error(`No NanoClimb binary for ${key}. Build from source instead.`);
  const pkg = `pi-nanoclimb-${key}`;
  let binary: string;
  try {
    binary = require.resolve(`${pkg}/nanoclimb`);
  } catch {
    throw Error(`Missing ${pkg}@${version}. Reinstall with optional dependencies enabled, or build from source.`);
  }
  const hash = createHash('sha256').update(readFileSync(binary)).digest('hex');
  if (hash !== nativeHashes[key]) throw Error(`Unexpected ${pkg} binary. Reinstall pi-nanoclimb@${version}.`);
  return binary;
}
const help = `/nanoclimb init --keep schedule.py --eval 'python3 eval.py' --min --unit cycles
/nanoclimb init "goal"  (Pi setup agent)
/nanoclimb eval [--best] | status | stop
/nanoclimb run [--workers 2 --legs 4 --budget-usd 5] [--apply]
Default: current model, one leg, keep records in .nanoclimb only.`;

// Tokenize only. No interpolation, globbing, command substitution or shell invocation here.
function words(input: string) {
  const result: string[] = [];
  let token = '', quote = '', escaped = false, started = false;
  for (const c of input) {
    if (escaped) { token += c; escaped = false; }
    else if (c === '\\' && quote !== "'") escaped = true;
    else if (quote) { if (c === quote) quote = ''; else token += c; }
    else if (c === '"' || c === "'") quote = c;
    else if (/\s/.test(c)) {
      if (started) result.push(token);
      token = ''; started = false; continue;
    } else token += c;
    started = true;
  }
  if (escaped || quote) throw Error('Unclosed quotation or escape');
  if (started) result.push(token);
  return result;
}

const options: Record<string, string[]> = {
  init: ['keep','eval','direction','unit','setup-model','eval-timeout'],
  run: ['workers','legs','swarm-mode','seed-dir','plateau-threshold','referee-thinking',
    'referee-interval-secs','context-window','leg-timeout'],
  eval: ['eval-timeout'], status: [], stop: [], help: [],
};
const common = ['model','thinking','budget-usd','leg-usd'];

export function parse(input: string) {
  const [action = 'help', ...args] = words(input);
  if (!Object.hasOwn(options, action)) throw Error(help);
  const values = new Set(options[action]);
  const flags = new Set<string>();
  if (action === 'init' || action === 'run') {
    common.forEach(k => values.add(k));
    flags.add('hint-first-leg');
  }
  if (action === 'init') { flags.add('min'); flags.add('max'); }
  if (action === 'run') { flags.add('apply'); flags.add('no-apply'); flags.add('no-referee'); }
  if (action === 'eval') flags.add('best');
  const seen = new Set<string>();
  const argv = [action];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('-') && action === 'init') { argv.push(arg); continue; }
    const match = /^--([a-z-]+)(?:=([\s\S]*))?$/.exec(arg);
    if (!match) throw Error(`Unexpected argument: ${arg}`);
    const [, key, inline] = match;
    if (values.has(key)) {
      const value = inline ?? args[++i];
      if (!value?.trim() || value.startsWith('--')) throw Error(`Missing --${key} value`);
      argv.push(`--${key}=${value}`);
    } else if (flags.has(key) && inline === undefined) {
      if (key !== 'apply') argv.push(arg);
    } else throw Error(`Unsupported ${action} option: ${arg}`);
    seen.add(key);
  }
  if (action === 'run') {
    if (seen.has('apply') && seen.has('no-apply')) throw Error('Conflicting apply flags');
    if (!seen.has('apply') && !seen.has('no-apply')) argv.push('--no-apply');
    if (!seen.has('legs')) argv.push('--legs=1');
  }
  return { action, argv, seen };
}

const clean = (s: string) => stripVTControlCharacters(s).replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '');

export function register(pi: ExtensionAPI, agentDir: string) {
  let active: { stop(): void } | undefined;
  pi.on('session_shutdown', () => { active?.stop(); });
  pi.registerCommand('nanoclimb', {
    description: 'Optimize a verified score with Pi workers: init, run, eval, status, stop',
    async handler(input, ctx) {
      try { await dispatch(input, ctx); }
      catch (e) { ctx.ui.notify(clean(e instanceof Error ? e.message : String(e)), 'error'); }
    },
  });

  async function dispatch(input: string, ctx: ExtensionCommandContext) {
    const { action, argv, seen } = parse(input);
    const ui = ctx.ui;
    if (action === 'help') return ui.notify(help, 'info');
    if (action === 'stop') {
      if (!active) return ui.notify('No active climb in this Pi session', 'info');
      active.stop();
      return;
    }
    const engine = resolveEngine();
    const readOnly = action === 'status';
    if (!readOnly && active) throw Error('Already running; use /nanoclimb status or stop');
    if (!readOnly && !ctx.hasUI) throw Error('Use interactive Pi to confirm execution');
    const planPath = join(ctx.cwd, '.nanoclimb', 'plan.json');
    if (action === 'init' && existsSync(planPath)) throw Error('Plan exists. Archive .nanoclimb before reinitializing.');
    const setup = action === 'init' && !(seen.has('keep') && seen.has('eval') && ['min','max','direction'].some(k => seen.has(k)));
    if (setup || action === 'run') {
      if (!seen.has('model') && ctx.model) {
        argv.push(`--model=${ctx.model.provider}/${ctx.model.id}`);
        if (action === 'run' && !seen.has('context-window')) argv.push(`--context-window=${ctx.model.contextWindow}`);
      }
      if (!seen.has('thinking')) argv.push(`--thinking=${pi.getThinkingLevel()}`);
    }
    if (!readOnly) {
      const plan = action === 'init' ? '' : readFileSync(planPath, 'utf8');
      const details = [ctx.cwd, JSON.stringify(argv), plan,
        action === 'init' ? 'Copies this project to .nanoclimb/base. Check the directory and exclude secrets first.' : '',
        setup ? 'Pi will design and execute an evaluator.' : '',
        setup || action === 'run' ? 'Uses Pi credentials. Costs are estimates, not hard limits.' : '',
        seen.has('apply') ? 'OVERWRITE workspace keep files on improvement.' : '',
        'Runs shell code as your user. Trusted projects only.'].filter(Boolean).join('\n');
      if (!await ui.confirm(`NanoClimb: ${action}?`, clean(details))) return;
      if (active || (plan && plan !== readFileSync(planPath, 'utf8'))) throw Error('Run or plan changed; try again');
    }
    const child = spawn(engine, argv, { cwd: ctx.cwd, stdio: 'pipe', env: {
      ...process.env, PI_NANOCLIMB_BIN: process.env.PI_NANOCLIMB_BIN || 'pi', PI_NANOCLIMB_AGENT: agentDir,
    }});
    let stopped = false, output = '', progress = '';
    const job = { stop() {
      if (stopped) return;
      stopped = true;
      child.stdin.end();
      ui.setStatus('nanoclimb', 'NanoClimb: stopping…');
    }};
    if (!readOnly) {
      active = job;
      ui.setStatus('nanoclimb', `NanoClimb: ${action}…`);
    }
    child.stdin.on('error', () => {}); // worker may exit concurrently with stop
    child.stdout.setEncoding('utf8').on('data', s => { output = (output + s).slice(-5000); });
    child.stderr.setEncoding('utf8').on('data', s => {
      progress = (progress + s).slice(-3000);
      if (!readOnly && !stopped) ui.setStatus('nanoclimb', clean(progress).trim().split('\n').at(-1)?.slice(0, 110));
    });
    child.on('error', err => { progress = err.message; });
    child.once('close', code => {
      if (active === job) { active = undefined; ui.setStatus('nanoclimb', undefined); }
      const result = stopped ? 'stopped' : code === 0 ? 'done' : 'failed';
      ui.notify(`NanoClimb ${action}: ${result}\n${clean(output || progress).trim()}`, code !== 0 && !stopped ? 'error' : 'info');
    });
  }
}
