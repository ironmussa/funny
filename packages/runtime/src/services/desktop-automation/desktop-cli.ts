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
 *
 * On Windows the binary found is run from a copy named `agent-desktop.exe`
 * (`overlayCapableBinary`): agent-desktop only starts its cursor overlay's
 * renderer from an image named exactly that, and npm installs it as
 * `agent-desktop-win32-x64.exe` (vercel-labs/agent-desktop#619, fixed after
 * 1.4.0). Drop the copy once the pinned version has the fix.
 */

import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  statSync,
  utimesSync,
} from 'fs';
import { basename, dirname, join } from 'path';

import { execute } from '@funny/core/git';
import { parseStoredJson } from '@funny/shared/json-validation';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import type { z } from 'zod';

import { DATA_DIR } from '../../lib/data-dir.js';
import { log } from '../../lib/logger.js';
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
  if (bundled) return overlayCapableBinary(bundled);
  const found = Bun.which('agent-desktop');
  if (!found) return null;
  if (process.platform !== 'win32' || !/\.(cmd|ps1)$/i.test(found)) {
    // Keep the binary where it is: the Linux clipboard helper must sit beside it.
    return overlayCapableBinary(realpathOr(found));
  }
  const exe = join(dirname(found), 'node_modules', 'agent-desktop', 'bin', 'agent-desktop.exe');
  return existsSync(exe) ? exe : null;
}

/** Where the Windows copy named `agent-desktop.exe` is kept. */
const OVERLAY_COPY_DIR = join(DATA_DIR, 'bin', 'agent-desktop');

/**
 * On Windows, `binary` itself when it is already named `agent-desktop.exe`,
 * else a copy of it with that name in `dir`, refreshed when the source's size
 * or modification time changes (an upgrade). Without that name the cursor
 * overlay never renders (vercel-labs/agent-desktop#619). Falls back to
 * `binary` when the copy cannot be written: the tools work, the overlay does not.
 * Other platforms are unaffected.
 */
export function overlayCapableBinary(
  binary: string,
  dir: string = OVERLAY_COPY_DIR,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32' || basename(binary).toLowerCase() === 'agent-desktop.exe') {
    return binary;
  }
  const copy = join(dir, 'agent-desktop.exe');
  try {
    const source = statSync(binary);
    if (existsSync(copy)) {
      const current = statSync(copy);
      if (current.size === source.size && current.mtimeMs === source.mtimeMs) return copy;
    }
    mkdirSync(dir, { recursive: true });
    // Write beside it, then swap: a runner that dies mid-copy leaves no half binary.
    const partial = `${copy}.partial`;
    copyFileSync(binary, partial);
    utimesSync(partial, source.atime, source.mtime);
    renameSync(partial, copy);
    return copy;
  } catch (error) {
    // A running overlay renderer keeps an old copy locked until it exits. Run
    // the installed version rather than a stale copy: the overlay is lost, not the tools.
    log.warn('Could not copy agent-desktop as agent-desktop.exe; the cursor overlay is off', {
      namespace: 'desktop-cli',
      error: error instanceof Error ? error.message : String(error),
    });
    return binary;
  }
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
  /**
   * The agent-desktop session to run in (`--session`): its snapshots, refs and
   * cursor overlay. Omitted or null: the CLI's default namespace.
   */
  session?: string | null;
  /**
   * Run with `--headed`: agent-desktop may move the user's real pointer, send
   * physical input and bring the window to the front. Only for a call the user
   * allowed in Preferences (`desktopHeadedEnabled`) and the agent asked for.
   */
  headed?: boolean;
}

/**
 * Run `agent-desktop <args>` and return its envelope's `data`. Never passes
 * `--force`, so the adapter's dangerous-shortcut guard stays on, and refuses
 * `--force` / `--headed` inside `args` (they may carry the agent's values).
 * Actions stay headless semantic calls unless the caller sets
 * `options.headed`, which adds `--headed` itself.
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
      message: 'funny never passes --force, and --headed only through its own option.',
    });
  }
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const argv = [
    ...args,
    ...(options.session ? ['--session', options.session] : []),
    ...(options.headed ? ['--headed'] : []),
  ];
  return ResultAsync.fromPromise(
    execute(binary, argv, {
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
