#!/usr/bin/env bun

/**
 * Builds the bundled `funny` server + local-runner executable and its companion
 * `funny-assets/` directory into `packages/desktop/resources/server/` for
 * Electron packaging (`electron-builder.yml` -> `extraResources`).
 *
 * One executable plays both roles via `FUNNY_STANDALONE_ROLE`:
 *   - `FUNNY_STANDALONE_ROLE=server`  -> central server serving `funny-assets/client/`
 *   - `FUNNY_STANDALONE_ROLE=runtime` -> local runner connected to the server
 *
 * Usage:
 *   bun scripts/build-server-binary.ts [--target bun-linux-x64] [--outdir packages/desktop/resources/server] [--no-bytecode]
 */

import { cp, mkdir, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { getBuildInfo } from './build-info.js';

const ROOT = resolve(import.meta.dir, '..');

/**
 * Optional packages the bundle may import dynamically but the compiled
 * desktop binary runs without. `playwright-core` is intentionally NOT excluded
 * here so the local runner can connect to Electron's embedded browser over CDP.
 */
const EXTERNALS = [
  'playwright',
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
    outdir: { type: 'string', default: 'packages/desktop/resources/server' },
    bytecode: { type: 'boolean', default: true },
    'no-bytecode': { type: 'boolean', default: false },
  },
});

function hostTarget(): string {
  const os = process.platform === 'win32' ? 'windows' : process.platform;
  return `bun-${os}-${process.arch}`;
}

async function run(cmd: string[], cwd = ROOT): Promise<void> {
  console.log(`$ ${cmd.join(' ')}`);
  const proc = Bun.spawn({ cmd, cwd, stdout: 'inherit', stderr: 'inherit' });
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`${cmd[0]} exited with ${code}`);
  }
}

async function sizeMb(path: string): Promise<string> {
  return `${((await stat(path)).size / 1024 / 1024).toFixed(1)} MB`;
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
const outDir = resolve(ROOT, values.outdir);
const exe = join(outDir, isWindows ? 'funny.exe' : 'funny');
const assetsDir = join(outDir, 'funny-assets');

const clientDist = join(ROOT, 'packages', 'client', 'dist');
if (!(await Bun.file(join(clientDist, 'index.html')).exists())) {
  console.error(
    'packages/client/dist is missing: run `bun run --cwd packages/client build` first.',
  );
  process.exit(1);
}

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

console.log(`Building desktop server/runner binary (${target}, ${buildInfo.label})`);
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

await cp(clientDist, join(assetsDir, 'client'), {
  recursive: true,
  filter: (src) => !src.endsWith('.gz') && !src.endsWith('.br') && !src.endsWith('.woff'),
});
await cp(join(ROOT, 'protocol'), join(assetsDir, 'protocol'), { recursive: true });
await cp(join(ROOT, 'packages', 'workflows', 'defaults'), join(assetsDir, 'defaults'), {
  recursive: true,
});

console.log(`✓ Desktop server/runner binary ready in ${outDir}`);
