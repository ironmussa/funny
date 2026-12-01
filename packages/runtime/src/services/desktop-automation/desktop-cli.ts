/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The `agent-desktop` CLI (vercel-labs/agent-desktop) as a function: run one
 * command, parse its JSON envelope, map its error codes to the stable codes
 * of the `funny_desktop` tools. The CLI reads the desktop's accessibility tree
 * (AT-SPI on Linux, AX on macOS, UI Automation on Windows) and acts on its
 * elements by ref; it never needs screenshots.
 *
 * The binary is `FUNNY_AGENT_DESKTOP_BIN`, else the copy installed with funny
 * (`agent-desktop` is an optional dependency of the runtime, the version its
 * schemas are tested with), else `agent-desktop` on `PATH`. On Windows a
 * global install puts a `.cmd` shim on `PATH` that a spawn cannot run without
 * a shell, so the native `.exe` beside the package's launcher is used instead.
 */

import { accessSync, constants, existsSync, realpathSync } from 'fs';
import { dirname, join } from 'path';

import { execute } from '@funny/core/git';
import { parseStoredJson } from '@funny/shared/json-validation';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import type { z } from 'zod';

import { envelopeSchema, type DesktopEnvelope, type EnvelopeError } from './desktop-schemas.js';

export type DesktopToolErrorCode =
  | 'desktop-unavailable'
  | 'desktop-busy'
  | 'invalid-arguments'
  | 'stale-ref'
  | 'ambiguous-target'
  | 'action-timeout'
  | 'policy-denied'
  | 'perm-denied'
  | 'unsupported'
  | 'action-failed';

export interface DesktopToolError {
  code: DesktopToolErrorCode;
  message: string;
}

const DEFAULT_TIMEOUT_MS = 20_000;
/** Snapshots of large windows run to a few megabytes of JSON. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

let cachedBinary: string | null | undefined;

/** The agent-desktop binary to run, or null when none is installed. */
export function resolveDesktopBinary(): string | null {
  if (cachedBinary !== undefined) return cachedBinary;
  cachedBinary = findBinary();
  return cachedBinary;
}

/** Forget the resolved binary (tests, or after the user installs it). */
export function resetDesktopBinary(): void {
  cachedBinary = undefined;
}

function findBinary(): string | null {
  const configured = process.env.FUNNY_AGENT_DESKTOP_BIN;
  if (configured) return existsSync(configured) ? configured : null;
  const bundled = bundledBinary(bundledPackageDir());
  if (bundled) return bundled;
  const found = Bun.which('agent-desktop');
  if (!found) return null;
  if (process.platform !== 'win32' || !/\.(cmd|ps1)$/i.test(found)) {
    // Keep the binary where it is: the Linux clipboard helper must sit beside it.
    return realpathOr(found);
  }
  const exe = join(dirname(found), 'node_modules', 'agent-desktop', 'bin', 'agent-desktop.exe');
  return existsSync(exe) ? exe : null;
}

/** The directory of the `agent-desktop` package installed with the runtime, or null. */
function bundledPackageDir(): string | null {
  try {
    return dirname(Bun.resolveSync('agent-desktop/package.json', import.meta.dir));
  } catch {
    // The optional dependency is not installed (or not for this platform).
    return null;
  }
}

/**
 * The package's native binary for this platform: `bin/agent-desktop-<platform>-<arch>`
 * (`.exe` on Windows). Its own launcher is a Node script (about 125 ms per call),
 * so it is spawned only on Linux / macOS when the native binary is not
 * executable: a package manager that did not trust the package skipped the
 * postinstall that sets the bit, and the launcher sets it itself.
 */
export function bundledBinary(packageDir: string | null): string | null {
  if (!packageDir) return null;
  const win = process.platform === 'win32';
  const native = join(
    packageDir,
    'bin',
    `agent-desktop-${process.platform}-${process.arch}${win ? '.exe' : ''}`,
  );
  if (!existsSync(native)) return null;
  // Keep the binary where it is: the Linux clipboard helper must sit beside it.
  if (win || isExecutable(native)) return realpathOr(native);
  const launcher = join(packageDir, 'bin', 'agent-desktop');
  return isExecutable(launcher) ? launcher : null;
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function realpathOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The CLI's error codes → the tool codes the agent reacts to. */
const CODE_MAP = new Map<string, DesktopToolErrorCode>([
  ['STALE_REF', 'stale-ref'],
  ['SNAPSHOT_NOT_FOUND', 'stale-ref'],
  ['ELEMENT_NOT_FOUND', 'stale-ref'],
  ['AMBIGUOUS_TARGET', 'ambiguous-target'],
  ['TIMEOUT', 'action-timeout'],
  ['POLICY_DENIED', 'policy-denied'],
  ['PERM_DENIED', 'perm-denied'],
  ['ACTION_NOT_SUPPORTED', 'unsupported'],
  ['PLATFORM_NOT_SUPPORTED', 'unsupported'],
  ['INVALID_ARGS', 'invalid-arguments'],
]);

/** The tool error for a failed envelope: the CLI's message and what to do next. */
export function envelopeError(error: EnvelopeError | null | undefined): DesktopToolError {
  const raw = error?.code ?? 'ACTION_FAILED';
  const parts = [`${raw}: ${error?.message ?? 'the command failed'}`];
  if (error?.suggestion) parts.push(`Suggestion: ${error.suggestion}`);
  if (error?.disposition?.retry) parts.push(`Retry: ${error.disposition.retry}.`);
  return { code: CODE_MAP.get(raw) ?? 'action-failed', message: parts.join(' ').slice(0, 1500) };
}

/** Parse the CLI's stdout: one JSON envelope (the last JSON line, if several). */
export function parseEnvelope(stdout: string): DesktopEnvelope | null {
  const lines = stdout.trim().split('\n').reverse();
  for (const line of lines) {
    const candidate = line.trim();
    if (!candidate.startsWith('{')) continue;
    const parsed = parseStoredJson(envelopeSchema, candidate, 'agent-desktop output');
    if (parsed.ok) return parsed.value;
  }
  return null;
}

export interface RunDesktopOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Run `agent-desktop <args>` and return its envelope's `data`. Never passes
 * `--force` or `--headed`: actions stay headless semantic calls and the
 * adapter's dangerous-shortcut guard stays on.
 */
export function runDesktop<S extends z.ZodType>(
  args: string[],
  schema: S,
  options: RunDesktopOptions = {},
): ResultAsync<z.output<S>, DesktopToolError> {
  const binary = resolveDesktopBinary();
  if (!binary) {
    return errAsync({
      code: 'desktop-unavailable',
      message:
        'agent-desktop is not installed on this runner. Install it (npm install -g agent-desktop) or set FUNNY_AGENT_DESKTOP_BIN.',
    });
  }
  if (args.some((a) => a === '--force' || a === '--headed')) {
    return errAsync({
      code: 'invalid-arguments',
      message: 'funny never passes --force or --headed.',
    });
  }
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return ResultAsync.fromPromise(
    execute(binary, args, {
      timeout,
      signal: options.signal,
      reject: false,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      skipPool: true,
    }),
    (cause): DesktopToolError => {
      const message = cause instanceof Error ? cause.message : String(cause);
      return /timed? ?out/i.test(message)
        ? { code: 'action-timeout', message: `agent-desktop did not answer within ${timeout} ms.` }
        : { code: 'action-failed', message: message.slice(0, 500) };
    },
  ).andThen((result): ResultAsync<z.output<S>, DesktopToolError> => {
    const envelope = parseEnvelope(result.stdout);
    if (!envelope) {
      const detail = (result.stderr || result.stdout).trim().slice(0, 500);
      return errAsync({
        code: 'action-failed',
        message: `agent-desktop returned no JSON (exit ${result.exitCode}): ${detail}`,
      });
    }
    if (!envelope.ok) return errAsync(envelopeError(envelope.error));
    const data = schema.safeParse(envelope.data);
    if (!data.success) {
      return errAsync({
        code: 'action-failed',
        message: `agent-desktop answered ${envelope.command ?? args[0]} in an unexpected shape (version ${envelope.version ?? '?'}): ${data.error.message.slice(0, 300)}`,
      });
    }
    return okAsync(data.data);
  });
}
