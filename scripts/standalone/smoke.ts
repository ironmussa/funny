#!/usr/bin/env bun

// Smoke test of a built standalone executable: starts it in a throwaway home
// folder, waits for the server's health check and the client page, and checks
// that the embedded local runner's gRPC session is active. Run by
// .github/workflows/release-binaries.yml on each OS before publishing.
//
// Usage: bun scripts/standalone/smoke.ts <path to funny[.exe]>

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const exe = process.argv[2];
if (!exe) {
  console.error('Usage: bun scripts/standalone/smoke.ts <path to funny executable>');
  process.exit(1);
}

const TIMEOUT_MS = 90_000;
const port = 39_000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${port}`;
const home = mkdtempSync(join(tmpdir(), 'funny-smoke-'));

let output = '';
const proc = Bun.spawn({
  cmd: [resolve(exe), '--no-open', '--port', String(port)],
  env: { ...process.env, HOME: home, USERPROFILE: home, CI: 'true' },
  stdout: 'pipe',
  stderr: 'pipe',
});
for (const stream of [proc.stdout, proc.stderr]) {
  void (async () => {
    for await (const chunk of stream) output += new TextDecoder().decode(chunk);
  })();
}

async function get(path: string): Promise<Response | null> {
  try {
    return await fetch(base + path, { signal: AbortSignal.timeout(5_000) });
  } catch {
    return null;
  }
}

function fail(reason: string): never {
  proc.kill();
  console.error(`✗ ${reason}\n--- funny output ---\n${output}`);
  process.exit(1);
}

const deadline = Date.now() + TIMEOUT_MS;
const checks = {
  health: false,
  client: false,
  runner: false,
};
while (Date.now() < deadline && !Object.values(checks).every(Boolean)) {
  if (proc.exitCode !== null) fail(`funny exited early with code ${proc.exitCode}`);
  if (!checks.health) checks.health = (await get('/api/health'))?.ok ?? false;
  if (!checks.client) {
    const page = await get('/');
    checks.client = !!page?.ok && (await page.text()).includes('<html');
  }
  checks.runner ||= output.includes('Runner gRPC session activated');
  await Bun.sleep(1_000);
}

proc.kill();
await proc.exited;
try {
  rmSync(home, { recursive: true, force: true });
} catch {
  // Windows can hold the database file a moment after the process exits.
}

const missing = Object.entries(checks)
  .filter(([, ok]) => !ok)
  .map(([name]) => name);
if (missing.length > 0) fail(`not ready after ${TIMEOUT_MS / 1000}s: ${missing.join(', ')}`);
console.log('✓ standalone executable: server healthy, client served, runner gRPC session active');
