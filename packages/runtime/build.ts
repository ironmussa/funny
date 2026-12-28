/**
 * Server build script — bundles all source code (including @funny/* workspace packages)
 * into a single dist/index.js file for robust npm publishing.
 *
 * Native/optional modules are marked external and resolved at runtime.
 * The pty-helper.mjs file is copied to dist/ since it runs as a separate Node.js process.
 */

import { cp, rm, mkdir } from 'fs/promises';
import { join } from 'path';

import { getBuildInfo } from '../../scripts/build-info';

const ROOT = import.meta.dir;
const DIST = join(ROOT, 'dist');

// Git-derived build identity, embedded as the __BUILD_INFO__ compile-time
// constant so the published bundle reports its build number in logs even when
// .git is absent at runtime (e.g. installed from an npm tarball).
const BUILD_INFO = getBuildInfo();

// Clean previous build
await rm(DIST, { recursive: true, force: true });
await mkdir(DIST, { recursive: true });

// Bundle server + all @funny/* workspace packages into a single file
const result = await Bun.build({
  // run-cli is what a background `funny_run_checks` job runs, as its own process.
  entrypoints: [join(ROOT, 'src/index.ts'), join(ROOT, 'src/services/checks/run-cli.ts')],
  outdir: DIST,
  // Both entries at the top of dist/ (dist/index.js, dist/run-cli.js): the
  // check tool finds run-cli.js next to the bundle, like pty-helper.mjs.
  naming: { entry: '[name].[ext]' },
  target: 'bun',
  define: {
    __BUILD_INFO__: JSON.stringify(BUILD_INFO),
  },
  // Bun.build() bundles by default — all workspace packages (@funny/shared,
  // @funny/core) and npm deps (hono, drizzle-orm, etc.) are inlined.
  external: [
    // The SDK resolves its native CLI relative to its own package at runtime.
    '@openai/codex-sdk',
    // Native binary — optional, dynamically imported in @funny/core
    'playwright',
    // node-pty is NOT imported by the server bundle directly.
    // It's only used in pty-helper.mjs which runs under Node.js.
    // Listed here just in case any transitive import pulls it in.
    'node-pty',
    // Optional native CLI: desktop-cli.ts finds its binary in the package's bin/ at runtime.
    'agent-desktop',
    // Starts its own daemon from the package's files (device-engine.ts).
    'agent-device',
  ],
  minify: false, // Keep readable for debugging production issues
  sourcemap: 'external', // Generate .js.map alongside the bundle
});

if (!result.success) {
  console.error('Build failed:');
  for (const log of result.logs) {
    console.error(log);
  }
  process.exit(1);
}

// Copy pty-helper.mjs to dist/ — it's spawned as a separate Node.js child process
// and references import.meta.dir at runtime (which resolves to dist/)
await cp(join(ROOT, 'src', 'services', 'pty-helper.mjs'), join(DIST, 'pty-helper.mjs'));

// Copy the test progress reporters to dist/ — the check runner passes their paths to
// a project's own vitest (`--reporter=`) and node (`--test-reporter=`), so they cannot
// be bundled either.
for (const reporter of ['vitest-progress-reporter.mjs', 'node-test-progress-reporter.mjs']) {
  await cp(join(ROOT, 'src', 'services', 'checks', reporter), join(DIST, reporter));
}

// Copy pty-daemon.ts to dist/ — pty-daemon-launcher starts it as a separate Bun
// process, so it cannot be bundled into the main runtime entry. The modules it
// imports relatively are copied alongside.
await cp(join(ROOT, 'src', 'services', 'pty-daemon.ts'), join(DIST, 'pty-daemon.ts'));
await cp(join(ROOT, 'src', 'services', 'pty-shell-end.ts'), join(DIST, 'pty-shell-end.ts'));
await cp(
  join(ROOT, 'src', 'services', 'pty-socket-framing.ts'),
  join(DIST, 'pty-socket-framing.ts'),
);

// Copy built-in pipeline YAMLs to dist/ — read at runtime by yaml-loader.ts
// via `import.meta.url`. After bundling, `import.meta.url` points at
// `dist/index.js`, so the loader expects `dist/defaults/`.
await cp(join(ROOT, '..', 'workflows', 'defaults'), join(DIST, 'defaults'), {
  recursive: true,
});

console.info(`Server build complete! (${BUILD_INFO.label})`);
for (const output of result.outputs) {
  const size = (output.size / 1024).toFixed(1);
  console.info(`  ${output.path} (${size} KB)`);
}
console.info(`  ${join(DIST, 'pty-helper.mjs')} (copied)`);
console.info(`  ${join(DIST, 'pty-daemon.ts')} (copied)`);
console.info(`  ${join(DIST, 'pty-shell-end.ts')} (copied)`);
console.info(`  ${join(DIST, 'pty-socket-framing.ts')} (copied)`);
