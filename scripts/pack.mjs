// Build publishable tarballs in isolation. Never publish the source manifest.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const { private: _, scripts, ...manifest } = JSON.parse(readFileSync('package.json'));
const { name, version, repository, license, author } = manifest;
const local = process.argv.includes('--local');
const platforms = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'];
const targets = local ? [`${process.platform}-${process.arch}`] : platforms;
const out = resolve(local ? 'dist/local' : 'dist/release');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

function pack(pkg, files, binary) {
  const cwd = `${out}/stage/${pkg.name}`;
  mkdirSync(cwd, { recursive: true });
  writeFileSync(`${cwd}/package.json`, JSON.stringify(pkg, null, 2) + '\n');
  for (const path of files) cpSync(path, `${cwd}/${path}`, { recursive: true });
  if (!binary) {
    const readme = readFileSync('README.md', 'utf8');
    const start = readme.indexOf('## Install');
    const end = readme.indexOf('## Watch the demo');
    if (start < 0 || end <= start) throw Error('Missing README installation sections');
    const install = `## Install

With Pi and Node.js 24 on macOS or glibc Linux (arm64 or x64):

\`\`\`sh
pi install npm:pi-nanoclimb
\`\`\`

Restart Pi or run \`/reload\`, then try \`/nanoclimb help\`. No Rust toolchain is needed.

To follow the example below, first clone the [source repository](https://github.com/erayack/pi-nanoclimb) and change into its directory.

`;
    writeFileSync(`${cwd}/README.md`, readme.slice(0, start) + install + readme.slice(end));
  }
  if (binary) {
    cpSync(binary, `${cwd}/nanoclimb`);
    chmodSync(`${cwd}/nanoclimb`, 0o755);
    writeFileSync(`${cwd}/README.md`, `Native engine for [pi-nanoclimb](https://github.com/erayack/pi-nanoclimb). Install the parent package with \`pi install npm:pi-nanoclimb\`.\n`);
  }
  execFileSync('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', out], { cwd, stdio: 'inherit' });
}

const optionalDependencies = {}, nativeHashes = {};
const licenses = ['engine/LICENSE-MIT', 'engine/LICENSE-APACHE'];
for (const target of targets) {
  if (!platforms.includes(target)) throw Error(`Unsupported platform: ${target}`);
  const [os, cpu] = target.split('-');
  const pkg = `${name}-${target}`;
  const binary = local ? 'engine/target/release/nanoclimb' : `dist/native/${target}/nanoclimb`;
  nativeHashes[target] = createHash('sha256').update(readFileSync(binary)).digest('hex');
  optionalDependencies[pkg] = version;
  pack({ name: pkg, version, description: `NanoClimb engine for ${target}`, repository, license, author,
    os: [os], cpu: [cpu], ...(os === 'linux' ? { libc: ['glibc'] } : {}) }, licenses, binary);
}
pack({ ...manifest, optionalDependencies, nativeHashes }, [
  ...licenses, 'README.md', 'GUIDE.md', 'index.ts', 'climb.ts', 'skills/nanoclimb/SKILL.md',
  'engine/examples/toy-schedule/eval.py', 'engine/examples/toy-schedule/schedule.py',
]);
rmSync(`${out}/stage`, { recursive: true });
