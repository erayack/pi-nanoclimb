// Serve only the packed files on loopback. Exercise the user's actual install command
// without publishing, accessing a model, or modifying their normal Pi configuration.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const folder = resolve(process.argv[2] || 'dist/local');
const files = new Map(), packages = new Map();
for (const name of readdirSync(folder).filter(s => s.endsWith('.tgz'))) {
  const path = join(folder, name);
  const pkg = JSON.parse(execFileSync('tar', ['-xOf', path, 'package/package.json']));
  const bytes = readFileSync(path);
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  files.set('/' + name, bytes);
  packages.set('/' + pkg.name, { pkg, name, integrity });
}
const registry = createServer((req, res) => {
  if (files.has(req.url)) return res.end(files.get(req.url));
  const entry = packages.get(req.url);
  if (!entry) { res.writeHead(404); return res.end('{}'); }
  const { pkg, name, integrity } = entry;
  const dist = { tarball: `${url}/${name}`, integrity };
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ name: pkg.name, 'dist-tags': { latest: pkg.version },
    versions: { [pkg.version]: { ...pkg, dist } } }));
});
registry.listen(0, '127.0.0.1');
await once(registry, 'listening');
const url = `http://127.0.0.1:${registry.address().port}`;
const cwd = mkdtempSync(join(tmpdir(), 'nanoclimb-install-'));
const env = { PATH: process.env.PATH, HOME: cwd, TMPDIR: tmpdir(), PI_CODING_AGENT_DIR: join(cwd, '.pi/agent'),
  npm_config_registry: url, npm_config_audit: 'false', npm_config_ignore_scripts: 'true', npm_config_fetch_retries: '0' };
let child;
try {
  await promisify(execFile)('pi', ['install', 'npm:pi-nanoclimb'], { cwd, env, timeout: 30000 });
  const native = packages.get(`/pi-nanoclimb-${process.platform}-${process.arch}`);
  execFileSync('tar', ['-xzf', join(folder, native.name), 'package/nanoclimb'], { cwd });
  // Keep the test project separate from the temporary agent directory.
  const project = mkdtempSync(join(cwd, 'toy-'));
  writeFileSync(join(project, 'score'), '448\n');
  execFileSync(join(cwd, 'package/nanoclimb'), ['init', '--keep', 'score', '--eval', 'cat score', '--min'], { cwd: project, env, stdio: 'pipe' });
  child = spawn('pi', ['--offline', '--no-mcp', '--mode', 'rpc'], { cwd: project, env, timeout: 20000, stdio: ['pipe', 'pipe', 'inherit'] });
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n');
  send({ type: 'get_commands' });
  let verified = false;
  for await (const line of createInterface({ input: child.stdout })) {
    const event = JSON.parse(line);
    if (event.command === 'get_commands') {
      const names = event.data.commands.map(c => c.name);
      for (const name of ['nanoclimb', 'skill:nanoclimb']) assert.equal(names.filter(n => n === name).length, 1, name);
      send({ type: 'prompt', message: '/nanoclimb status' });
    }
    if (event.method === 'notify') {
      assert.match(event.message, /NanoClimb status: done[\s\S]*448 → 448/);
      verified = true;
      break;
    }
  }
  assert.ok(verified, 'Pi did not report the native score');
  console.log(`Verified pi install npm:pi-nanoclimb + skill + native status on ${process.platform}-${process.arch}`);
} finally {
  child?.kill();
  registry.closeAllConnections();
  registry.close();
  rmSync(cwd, { recursive: true, force: true });
}
