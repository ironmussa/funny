/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The `agent-browser` CLI (vercel-labs/agent-browser) as a function: run one
 * command against one daemon session, parse its `--json` envelope
 * (`{success, data, error}`), and map its failures to the codes of the
 * `browser_*` tools (openspec `agent-browser-engine`, D1).
 *
 * Every name the CLI sees comes from the runner, never from the agent (D2):
 * the socket directory is per funny user (mode `0700`), and the daemon
 * session name is a short hash of funny's browser session id. Names are
 * hashed because a Unix socket path is limited to about 108 bytes and the
 * daemon's socket is `<dir>/namespaces/<namespace>/run/<session>.sock`.
 *
 * The binary is `FUNNY_AGENT_BROWSER_BIN`, else the copy installed with the
 * runtime (the package ships a native binary per platform, so no launcher is
 * spawned), else `agent-browser` on `PATH`.
 */

import { createHash } from 'crypto';
import { accessSync, chmodSync, constants, existsSync, mkdirSync, realpathSync } from 'fs';
import { dirname, join } from 'path';

import { execute } from '@funny/core/git';
import { parseStoredJson } from '@funny/shared/json-validation';
import { errAsync, okAsync, Result, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { DATA_DIR } from '../../lib/data-dir.js';
import type { BrowserToolError } from '../browser-automation/browser-tools.js';

/** The version funny's schemas are tested with (`design.md`, D8). */
export const AGENT_BROWSER_VERSION = '0.45.1';

const DEFAULT_TIMEOUT_MS = 25_000;
/** Snapshots are capped by `--max-output`; this only bounds a misbehaving CLI. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
/** `sun_path` is 108 bytes on Linux, 104 on macOS. */
const MAX_SOCKET_PATH = 100;
/** One namespace per socket directory: the directory is already per user. */
const NAMESPACE = 'funny';

// ── Binary ─────────────────────────────────────────────────────

let cachedBinary: string | undefined;

/**
 * The agent-browser binary to run, or null when none is installed. Only a
 * found binary is kept: one installed while the runner runs (`bun install`
 * after a pull) is found on the next call, without a restart.
 */
export function resolveAgentBrowserBinary(): string | null {
  if (cachedBinary !== undefined) return cachedBinary;
  const found = findBinary();
  if (found) cachedBinary = found;
  return found;
}

/** Forget the resolved binary (tests, or after an install). */
export function resetAgentBrowserBinary(): void {
  cachedBinary = undefined;
}

function findBinary(): string | null {
  const configured = process.env.FUNNY_AGENT_BROWSER_BIN;
  if (configured) return existsSync(configured) ? configured : null;
  const bundled = bundledAgentBrowserBinary(bundledPackageDir());
  if (bundled) return bundled;
  const found = Bun.which('agent-browser');
  return found ? realpathOr(found) : null;
}

function bundledPackageDir(): string | null {
  try {
    return dirname(Bun.resolveSync('agent-browser/package.json', import.meta.dir));
  } catch {
    // The optional dependency is not installed (or not for this platform).
    return null;
  }
}

/** The platform packages (`@agent-browser/cli-<target>`) that may hold this platform's binary. */
function platformPackageTargets(platform: NodeJS.Platform, arch: string): string[] {
  if (platform === 'linux') return [`linux-${arch}-gnu`, `linux-${arch}-musl`];
  if (platform === 'win32') return [`win32-${arch}-msvc`];
  return [`${platform}-${arch}`];
}

/**
 * The package's native binary for this platform, when it is executable.
 * npm's postinstall copies it to `bin/agent-browser-<platform>-<arch>`; a
 * package manager that skips the postinstall (bun) leaves it in the platform
 * package (`@agent-browser/cli-<target>/bin/agent-browser`), resolved from
 * `agent-browser`'s own directory.
 */
export function bundledAgentBrowserBinary(
  packageDir: string | null,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  resolvePlatformPackage: (target: string, from: string) => string | null = platformPackageDir,
): string | null {
  if (!packageDir) return null;
  const exe = platform === 'win32' ? '.exe' : '';
  const candidates = [join(packageDir, 'bin', `agent-browser-${platform}-${arch}${exe}`)];
  for (const target of platformPackageTargets(platform, arch)) {
    const dir = resolvePlatformPackage(target, packageDir);
    if (dir) candidates.push(join(dir, 'bin', `agent-browser${exe}`));
  }
  for (const native of candidates) {
    if (!existsSync(native)) continue;
    if (platform !== 'win32' && !isExecutable(native)) continue;
    return realpathOr(native);
  }
  return null;
}

function platformPackageDir(target: string, from: string): string | null {
  try {
    return dirname(Bun.resolveSync(`@agent-browser/cli-${target}/package.json`, from));
  } catch {
    return null;
  }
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

// ── Names and directories (D2) ─────────────────────────────────

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

/** Where a funny user's agent-browser state lives on this runner. */
export function userBrowserDir(userId: string, dataDir: string = DATA_DIR): string {
  return join(dataDir, 'ab', shortHash(userId));
}

/** The daemon session name of a funny browser session (`thread:<id>`, …). */
export function daemonSessionName(sessionId: string): string {
  return `s${shortHash(sessionId)}`;
}

export interface AgentBrowserUser {
  userId: string;
  /** Overrides `DATA_DIR` (tests). */
  dataDir?: string;
}

/** The socket directory of a user's daemons; its `0700` mode is the boundary between users. */
export function socketDirFor(user: AgentBrowserUser): string {
  return join(userBrowserDir(user.userId, user.dataDir), 'sock');
}

/** The socket path the CLI will use, to check it fits `sun_path`. */
function socketPathFor(user: AgentBrowserUser, session: string): string {
  return join(socketDirFor(user), 'namespaces', NAMESPACE, 'run', `${session}.sock`);
}

/** Create the user's socket directory with mode `0700` (also when it already exists). */
function ensureSocketDir(user: AgentBrowserUser): string {
  const dir = socketDirFor(user);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

/** The environment that points the CLI at the user's own socket directory. */
function agentBrowserEnv(user: AgentBrowserUser, attachTo: string | null | undefined) {
  return {
    AGENT_BROWSER_SOCKET_DIR: socketDirFor(user),
    AGENT_BROWSER_NAMESPACE: NAMESPACE,
    ...(attachTo && { AGENT_BROWSER_CDP: attachTo }),
  };
}

// ── Running a command (D1) ─────────────────────────────────────

const envelopeSchema = z.object({
  success: z.boolean(),
  data: z.unknown().optional(),
  error: z.string().nullish(),
});

type Envelope = z.infer<typeof envelopeSchema>;

/** Parse the CLI's stdout: one JSON envelope (the last JSON line, if several). */
function parseAgentBrowserEnvelope(stdout: string): Envelope | null {
  const lines = stdout.trim().split('\n').reverse();
  for (const line of lines) {
    const candidate = line.trim();
    if (!candidate.startsWith('{')) continue;
    const parsed = parseStoredJson(envelopeSchema, candidate, 'agent-browser output');
    if (parsed.ok) return parsed.value;
  }
  return null;
}

const batchSchema = z.tuple([
  z.object({ success: z.boolean(), result: z.unknown(), error: z.string().nullish() }),
]);

/** The answer to a batch of one command, as its own envelope; a refused batch answers a plain one. */
function parseBatchEnvelope(stdout: string): Envelope | null {
  for (const line of stdout.trim().split('\n').reverse()) {
    if (!line.trim().startsWith('[')) continue;
    const parsed = parseStoredJson(batchSchema, line.trim(), 'agent-browser batch output');
    if (!parsed.ok) continue;
    const [{ success, result, error }] = parsed.value;
    return { success, data: result, error };
  }
  return parseAgentBrowserEnvelope(stdout);
}

/** A failed envelope's message → the tool error the agent reacts to. */
export function agentBrowserError(message: string): BrowserToolError {
  const text = message.trim().slice(0, 1500) || 'the command failed';
  if (/^Unknown ref\b/i.test(text)) {
    return {
      code: 'stale-ref',
      message: `${text}. Call browser_snapshot and use a ref from it.`,
    };
  }
  if (/\btab_gone\b/.test(text) || /CDP connection failed/i.test(text)) {
    return { code: 'no-browser-session', message: text };
  }
  if (/driver_failed_to_start|Auto-launch failed/i.test(text)) {
    return { code: 'browser-unavailable', message: text };
  }
  if (/timed? ?out|timeout/i.test(text)) return { code: 'action-timeout', message: text };
  return { code: 'action-failed', message: text };
}

export interface RunAgentBrowserOptions {
  user: AgentBrowserUser;
  /** The daemon session (`daemonSessionName(...)` or `HOST_SESSION`). */
  session: string;
  /** Global flags placed before the command (`--profile`, `--pin-tab`, …). Built by the engine, never by the agent. */
  flags?: string[];
  /**
   * DevTools URL of the browser the session attaches to. It may carry a token,
   * so it goes in the environment: every user of the machine can read a
   * command line.
   */
  attachTo?: string | null;
  /** The command holds text typed into a page: send it on standard input, never as arguments. */
  privateArgs?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Run `agent-browser --session <s> --json [flags] <args>` and return its
 * `data` parsed with `schema`. Fails closed: no binary, a socket path that
 * does not fit, no JSON, `success: false` or an unexpected shape are errors.
 */
export function runAgentBrowser<S extends z.ZodType>(
  args: string[],
  schema: S,
  options: RunAgentBrowserOptions,
): ResultAsync<z.output<S>, BrowserToolError> {
  const binary = resolveAgentBrowserBinary();
  if (!binary) {
    return errAsync({
      code: 'browser-unavailable',
      message: `agent-browser is not installed on this runner. Install agent-browser@${AGENT_BROWSER_VERSION} or set FUNNY_AGENT_BROWSER_BIN.`,
    });
  }
  if (!/^[A-Za-z0-9_-]+$/.test(options.session)) {
    return errAsync({
      code: 'invalid-arguments',
      message: `Invalid agent-browser session name: ${options.session}`,
    });
  }
  const socketPath = socketPathFor(options.user, options.session);
  if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH) {
    return errAsync({
      code: 'browser-unavailable',
      message: `The browser socket path is too long (${socketPath}). Move funny's data directory to a shorter path.`,
    });
  }
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const { privateArgs = false } = options;
  // A batch of one, read from standard input; its answer does not repeat the command.
  const command = privateArgs ? ['batch', '--omit-command'] : args;
  // `--json` goes before the command: after a `--` boundary (text from the
  // agent) it would be read as literal text and typed into the page.
  const argv = ['--session', options.session, '--json', ...(options.flags ?? []), ...command];

  const socketDir = Result.fromThrowable(
    () => ensureSocketDir(options.user),
    (cause): BrowserToolError => ({
      code: 'browser-unavailable',
      message: `Could not create the browser socket directory: ${cause instanceof Error ? cause.message : String(cause)}`,
    }),
  )();
  if (socketDir.isErr()) return errAsync(socketDir.error);

  return ResultAsync.fromPromise(
    execute(binary, argv, {
      timeout,
      signal: options.signal,
      reject: false,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      skipPool: true,
      stdin: privateArgs ? JSON.stringify([args]) : undefined,
      env: agentBrowserEnv(options.user, options.attachTo),
    }),
    (cause): BrowserToolError => {
      const message = cause instanceof Error ? cause.message : String(cause);
      return /timed? ?out/i.test(message)
        ? {
            code: 'action-timeout',
            message: `agent-browser did not answer within ${timeout} ms.`,
          }
        : { code: 'action-failed', message: message.slice(0, 500) };
    },
  ).andThen((result): ResultAsync<z.output<S>, BrowserToolError> => {
    const envelope = privateArgs
      ? parseBatchEnvelope(result.stdout)
      : parseAgentBrowserEnvelope(result.stdout);
    if (!envelope) {
      const detail = (result.stderr || result.stdout).trim().slice(0, 500);
      return errAsync({
        code: 'action-failed',
        message: `agent-browser returned no JSON (exit ${result.exitCode}): ${detail}`,
      });
    }
    if (!envelope.success) return errAsync(agentBrowserError(envelope.error ?? ''));
    const data = schema.safeParse(envelope.data);
    if (!data.success) {
      return errAsync({
        code: 'action-failed',
        message: `agent-browser answered ${args[0] ?? 'a command'} in an unexpected shape (expected version ${AGENT_BROWSER_VERSION}): ${data.error.message.slice(0, 300)}`,
      });
    }
    return okAsync(data.data);
  });
}
