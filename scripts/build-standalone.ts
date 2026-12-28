#!/usr/bin/env bun

// Builds the standalone `funny` executable for one OS / architecture and packs
// it with the files it cannot embed:
//
//   funny-<version>-<os>-<arch>/
//     funny[.exe]          bun build --compile of scripts/standalone/entry.ts
//     funny-assets/
//       client/            packages/client/dist (run `bun run --cwd packages/client build` first)
//       protocol/          gRPC proto descriptors
//       defaults/          built-in factory flows and pipelines
//
// Usage:
//   bun scripts/build-standalone.ts [--target bun-linux-x64] [--outdir dist/standalone]
//                                   [--no-bytecode] [--upx] [--no-archive]
//
// --target defaults to the host. Size options:
//   • always --minify (drops dead code from the dependencies);
//   • --bytecode by default: faster start, but the executable grows ~40%;
//   • --upx compresses the executable with UPX (`upx` on PATH). Linux and
//     Windows only: UPX breaks macOS executables' code signature.
//
// Claude Code is not embedded: the executable runs the `claude` placed in
// funny-assets/, else the host's (packages/core/src/agents/claude-executable.ts).

import { cp, mkdir, rm, stat } from 'fs/promises';
import { join, resolve } from 'path';
import { parseArgs } from 'util';

import { getBuildInfo } from './build-info';

const ROOT = resolve(import.meta.dir, '..');

/** Optional packages the bundle may import but the executable runs without. */
const EXTERNALS = [
  'playwright',
  'playwright-core',
  'chromium-bidi',
  'electron',
  'node-pty',
  '@openai/codex-sdk',
  '@earendil-works/pi-coding-agent',
  'agent-desktop',
  'agent-device',
];

const { values } = parseArgs({
  options: {
    target: { type: 'string' },
    outdir: { type: 'string', default: 'dist/standalone' },
    bytecode: { type: 'boolean', default: true },
    'no-bytecode': { type: 'boolean', default: false },
    upx: { type: 'boolean', default: false },
    'no-archive': { type: 'boolean', default: false },
  },
});

function hostTarget(): string {
  const os = process.platform === 'win32' ? 'windows' : process.platform;
  return `bun-${os}-${process.arch}`;
}

const target = values.target ?? hostTarget();
const [, os, arch] = target.split('-');
if (!os || !arch || !['linux', 'darwin', 'windows'].includes(os)) {
  console.error(`Unsupported --target ${target} (expected bun-<linux|darwin|windows>-<arch>)`);
  process.exit(1);
}
const isWindows = os === 'windows';
const useBytecode = values.bytecode && !values['no-bytecode'];

const buildInfo = getBuildInfo();
const name = `funny-${buildInfo.version}-${os}-${arch}`;
const outRoot = resolve(ROOT, values.outdir);
const pkgDir = join(outRoot, name);
const exe = join(pkgDir, isWindows ? 'funny.exe' : 'funny');
const assets = join(pkgDir, 'funny-assets');

async function run(cmd: string[], cwd = ROOT): Promise<void> {
  console.log(`$ ${cmd.join(' ')}`);
  const proc = Bun.spawn({ cmd, cwd, stdout: 'inherit', stderr: 'inherit' });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`${cmd[0]} exited with ${code}`);
}

async function sizeMb(path: string): Promise<string> {
  return `${((await stat(path)).size / 1024 / 1024).toFixed(1)} MB`;
}

const clientDist = join(ROOT, 'packages', 'client', 'dist');
if (!(await Bun.file(join(clientDist, 'index.html')).exists())) {
  console.error(
    'packages/client/dist is missing: run `bun run --cwd packages/client build` first.',
  );
  process.exit(1);
}

await rm(pkgDir, { recursive: true, force: true });
await mkdir(pkgDir, { recursive: true });

console.log(`Building ${name} (${target}, ${buildInfo.label})`);
await run([
  process.execPath,
  'build',
  'scripts/standalone/entry.ts',
  '--compile',
  `--target=${target}`,
  '--minify',
  ...(useBytecode ? ['--bytecode', '--format=esm'] : []),
  `--define=__BUILD_INFO__=${JSON.stringify(buildInfo)}`,
  ...EXTERNALS.map((e) => `--external=${e}`),
  `--outfile=${exe}`,
]);
console.log(`  executable: ${await sizeMb(exe)}`);

if (values.upx) {
  if (os === 'darwin') {
    console.warn('  --upx skipped: UPX breaks the code signature of macOS executables.');
  } else {
    await run(['upx', '-9', '--no-progress', exe]);
    console.log(`  after UPX: ${await sizeMb(exe)}`);
  }
}

await cp(clientDist, join(assets, 'client'), {
  recursive: true,
  filter: (src) => !src.endsWith('.gz') && !src.endsWith('.br') && !src.endsWith('.woff'),
});
await cp(join(ROOT, 'protocol'), join(assets, 'protocol'), { recursive: true });
await cp(join(ROOT, 'packages', 'workflows', 'defaults'), join(assets, 'defaults'), {
  recursive: true,
});

if (!values['no-archive']) {
  // bsdtar (macOS, Windows) writes a zip from the extension; GNU tar (Linux) needs zip.
  // On Windows the archive name is relative: GNU tar (Git Bash's, if it comes first
  // on PATH) reads `D:\...` as a remote host, so System32's bsdtar is called by path.
  const archive = join(outRoot, `${name}${isWindows ? '.zip' : '.tar.gz'}`);
  await rm(archive, { force: true });
  if (!isWindows) await run(['tar', '-czf', archive, name], outRoot);
  else if (process.platform === 'linux') await run(['zip', '-qr', archive, name], outRoot);
  else await run([windowsTar(), '-a', '-cf', `${name}.zip`, name], outRoot);
  console.log(`  archive: ${archive} (${await sizeMb(archive)})`);
}

console.log(`✓ ${name} built in ${pkgDir}`);

/**
 * Windows' own bsdtar on a Windows host, not the GNU tar Git for Windows puts on
 * PATH (macOS's tar is bsdtar already).
 */
function windowsTar(): string {
  if (process.platform !== 'win32') return 'tar';
  const root = process.env.SystemRoot ?? 'C:\\Windows';
  return join(root, 'System32', 'tar.exe');
}
