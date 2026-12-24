/**
 * The version a server or runner process reports in its telemetry. Node / Bun
 * only: the browser client has its own source (`client/src/lib/telemetry-identity.ts`).
 */
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isTelemetryExportEnabled, telemetryVersion } from './telemetry-identity.js';

/** Injected by the build (scripts/build-info.ts); absent when the source runs unbundled. */
declare const __BUILD_INFO__: { commit: string; dirty: boolean } | undefined;

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 5_000,
  }).trim();
}

/** The version of the checkout at `cwd`, or `dev` when git cannot tell. */
export function checkoutVersion(cwd: string): string {
  try {
    return telemetryVersion({
      commit: git(cwd, ['rev-parse', 'HEAD']).slice(0, 8),
      dirty: git(cwd, ['status', '--porcelain']).length > 0,
    });
  } catch {
    return 'dev';
  }
}

/**
 * The commit this process runs: the one its bundle was built from, else the
 * checkout's at this moment (the code was just loaded from it). Git is not
 * asked when nothing is exported.
 */
export function processVersion(): string {
  if (typeof __BUILD_INFO__ !== 'undefined') return telemetryVersion(__BUILD_INFO__);
  if (!isTelemetryExportEnabled()) return 'dev';
  return checkoutVersion(dirname(fileURLToPath(import.meta.url)));
}
