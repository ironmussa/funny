import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { posix, resolve } from 'node:path';

import { createConcurrencyLimiter, runAsync, waitFor } from '@funny/shared/async';
import { processError, internal, type DomainError } from '@funny/shared/errors';
import { buildChildEnv, scrubSensitiveEnv } from '@funny/shared/lib/child-env';
import { ResultAsync } from 'neverthrow';

import { createDebugLogger } from '../debug.js';
import { appendGitConfigEnv } from './git-config-env.js';
import { workIn } from './working-folders.js';

const log = createDebugLogger('git');

/** Whether we're running under Bun (vs Node/vitest) */
const hasBun = typeof globalThis.Bun !== 'undefined';

const POSIX_SYSTEM_PATHS = ['/usr/local/bin', '/usr/bin', '/bin'];

/** Environment variables a command sets on top of the env it inherits. */
export interface EnvOverrides {
  [name: string]: string;
}

/**
 * Git runs headless on the runner: it must fail instead of asking for
 * credentials. `GIT_TERMINAL_PROMPT` stops git's own prompt; `GCM_INTERACTIVE`
 * stops Git Credential Manager's windows (on Windows its account picker opened
 * on the user's desktop during background fetches). Stored credentials are
 * still used. A caller's override wins.
 */
const NON_INTERACTIVE_GIT_ENV: Readonly<EnvOverrides> = {
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
};

/**
 * Service managers and desktop launchers can provide a reduced PATH that omits
 * the system Git installation. Keep the inherited environment, but make the
 * standard POSIX command locations available to every Git subprocess. The
 * inherited env is scrubbed of funny infrastructure secrets (security M8): git
 * hooks and shell commands run repository-controlled code.
 */
export function buildProcessEnv(
  overrides?: Record<string, string>,
  inherited: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const env = { ...scrubSensitiveEnv(inherited), ...NON_INTERACTIVE_GIT_ENV, ...overrides };
  if (platform !== 'win32') {
    const paths = (env.PATH ?? '').split(posix.delimiter).filter(Boolean);
    for (const systemPath of POSIX_SYSTEM_PATHS) {
      if (!paths.includes(systemPath)) paths.push(systemPath);
    }
    env.PATH = paths.join(posix.delimiter);
  }
  return env;
}

/**
 * Turns git's automatic maintenance off (`gc.auto` for git older than 2.29).
 * funny fetches in the background many times an hour, and a fetch that ends
 * over the loose object threshold starts a detached `git gc` that can stall
 * the disk for minutes while agents work. The runner cleans repositories
 * itself, when they are idle (`runtime/services/git-maintenance.ts`).
 */
const NO_AUTO_MAINTENANCE: Readonly<EnvOverrides> = {
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'maintenance.auto',
  GIT_CONFIG_VALUE_0: 'false',
  GIT_CONFIG_KEY_1: 'gc.auto',
  GIT_CONFIG_VALUE_1: '0',
};

/**
 * The environment of a command. Every `git fetch`, and every `git pull`, which
 * fetches, gets NO_AUTO_MAINTENANCE here, for that process only: through the
 * environment, so its arguments, and the errors that quote them, stay the
 * caller's.
 */
function processEnvFor(
  command: string,
  args: string[],
  overrides?: Record<string, string>,
): Record<string, string | undefined> {
  if (command !== 'git') return buildChildEnv(overrides);
  if (args[0] !== 'fetch' && args[0] !== 'pull') return buildProcessEnv(overrides);
  return buildProcessEnv(
    appendGitConfigEnv(overrides, NO_AUTO_MAINTENANCE, process.env.GIT_CONFIG_COUNT),
  );
}

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Cross-platform shell: Git Bash on Windows, sh elsewhere.
 *
 * On Windows, bare `bash` can resolve to WSL's bash (C:\Windows\System32\bash.exe)
 * instead of Git Bash, producing /mnt/c/ paths and a broken environment (no node,
 * bun, gh, etc.). We resolve Git Bash explicitly via its standard install path.
 */
function resolveShell(): string {
  if (process.platform !== 'win32') return 'sh';

  // Try the standard Git for Windows install path first
  const gitBashPaths = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ];
  for (const p of gitBashPaths) {
    if (existsSync(p)) return p;
  }

  // Fallback: hope the right bash is first in PATH
  return 'bash';
}

export const SHELL = resolveShell();

/**
 * Execute a shell command string cross-platform.
 * Wraps the command in `bash -c` (Windows) or `sh -c` (Unix).
 */
export async function executeShell(
  command: string,
  options: ProcessOptions = {},
): Promise<ProcessResult> {
  return execute(SHELL, ['-c', command], options);
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** The deadline `runAsync` enforces: undefined (none) when the caller passed 0. */
function resolveTimeoutMs(options: ProcessOptions): number | undefined {
  const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
  return timeout > 0 ? timeout : undefined;
}

export interface ProcessOptions {
  cwd?: string;
  /**
   * Deadline in milliseconds (default 30 s). Set to 0 to disable it, for
   * commands whose length depends on the repository (a large checkout) or on
   * user hooks; give those a `signal` instead if they must be cancellable.
   */
  timeout?: number;
  /** Cancel an in-flight process. */
  signal?: AbortSignal;
  env?: Record<string, string>;
  reject?: boolean; // false = don't throw on non-zero exit
  stdin?: string; // data to write to stdin
  /** Skip the concurrency pool (e.g. for critical single-shot commands). */
  skipPool?: boolean;
  /**
   * Called when the command leaves the concurrency pool's queue and its process
   * starts, so a caller can tell time waited from time run.
   */
  onStart?: () => void;
  /**
   * Maximum bytes to buffer for stdout+stderr combined. Process is killed and
   * the promise rejects if exceeded. Defaults to DEFAULT_MAX_OUTPUT_BYTES.
   * Set to 0 to disable the cap (use with care — large diffs can OOM).
   */
  maxOutputBytes?: number;
  /**
   * Receives stderr as it arrives (decoded text), for progress a caller shows
   * live (`git clone --progress`). The full stderr is still in the result.
   */
  onStderr?: (chunk: string) => void;
  /**
   * Run the command in its own process group (a new session, POSIX only) and
   * SIGKILL the whole group when the command exits, times out, is aborted or
   * overflows, so nothing it started in the background outlives it. For
   * commands that run arbitrary project code (test suites); off by default.
   * `'on-cancel'` leaves the group alone when the command exits by itself.
   */
  killProcessGroup?: boolean | 'on-cancel';
  /**
   * The signal the process group gets instead of SIGKILL, for a command that
   * must clean up after itself: git removes its lock files on SIGTERM.
   */
  groupSignal?: 'SIGTERM';
  /**
   * When the command is aborted, times out or overflows, settle only once it
   * has ended (bounded by TREE_EXIT_WAIT_MS), so the caller can clean up after
   * it. On Windows, also end the processes it started: they do not end with
   * their parent, and a survivor keeps its working directory locked (`git
   * clone` over HTTP runs `git-remote-http`). POSIX keeps the plain SIGTERM, on
   * which git ends its helpers and removes a partial clone.
   */
  awaitEndOnCancel?: boolean;
}

/** How long a cancelled command waits for its killed process tree to be gone. */
const TREE_EXIT_WAIT_MS = 2_000;

function wantsTreeKill(options: ProcessOptions): boolean {
  return options.awaitEndOnCancel === true && process.platform === 'win32';
}

/**
 * Ends `pid` and its descendants. The parent must still be alive: taskkill
 * finds the descendants through it. `fallback` runs when taskkill cannot.
 */
function killWindowsTree(pid: number | undefined, fallback: () => void): void {
  if (!pid) return;
  spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    .on('error', fallback)
    .on('exit', (code) => {
      if (code !== 0) fallback();
    });
}

/** Resolves when `work` settles, or after `ms`. */
async function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([work.catch(() => {}), deadline]);
  clearTimeout(timer);
}

/** Whether `options` asks for a process group this platform can give. */
function wantsProcessGroup(options: ProcessOptions): boolean {
  return Boolean(options.killProcessGroup) && process.platform !== 'win32';
}

/** Whether the group also dies when its command exits by itself. */
function wantsGroupEndAtExit(options: ProcessOptions): boolean {
  return options.killProcessGroup === true && process.platform !== 'win32';
}

/**
 * Signal the process group led by `pid` (SIGKILL by default), a child spawned detached (so its
 * group id is its own pid, never this process's group). A group already gone
 * is fine.
 */
function killGroup(pid: number | undefined, signal: NodeJS.Signals = 'SIGKILL'): void {
  if (!pid || pid <= 1 || pid === process.pid) return;
  try {
    process.kill(-pid, signal);
  } catch {}
}

/**
 * 16 MiB default for stdout + stderr together — protects the runner from a
 * command that prints far more than its caller expects. The whole output is
 * held in memory (twice while it is decoded), so the default stays small.
 */
export const DEFAULT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/**
 * The cap for commands whose output is legitimately large: whole working-tree
 * diffs, a file's full-context diff, a pull request's diff, full file
 * listings. Pass it as `maxOutputBytes` at those call sites.
 */
export const LARGE_OUTPUT_BYTES = 50 * 1024 * 1024;

/** The output passed `maxOutputBytes`. Thrown even with `reject: false`. */
export class ProcessOutputTooLargeError extends Error {
  constructor(
    public command: string,
    public limit: number,
  ) {
    super(`Command output exceeded ${limit} bytes: ${command}`);
    this.name = 'ProcessOutputTooLargeError';
  }
}

export class ProcessExecutionError extends Error {
  constructor(
    message: string,
    public exitCode: number,
    public stdout: string,
    public stderr: string,
    public command: string,
  ) {
    super(message);
    this.name = 'ProcessExecutionError';
  }
}

// ─── Concurrency pools ──────────────────────────────────
// Read-only git commands use --no-optional-locks and don't contend for
// .git/index.lock, so they can safely run at high concurrency.
const readPool = createConcurrencyLimiter(20);

// Mutating local git commands (add, commit, checkout, …) take locks and must be
// limited to avoid contention and corruption.
const writePool = createConcurrencyLimiter(4);

// Network git commands (push, pull, fetch) can take minutes on a slow remote.
// They get their own pool so a few slow pushes never stall local commits.
const networkPool = createConcurrencyLimiter(4);

// Local writes in one working directory contend for the same index.lock, so
// run them one at a time per directory instead of failing on the lock. Writes
// in other directories still run in parallel (up to the write pool).
const directoryTails = new Map<string, Promise<unknown>>();

function serializeByDirectory<T>(cwd: string | undefined, work: () => Promise<T>): Promise<T> {
  if (!cwd) return work();
  const previous = directoryTails.get(cwd) ?? Promise.resolve();
  const current = previous.then(work, work);
  const tail = current.catch(() => undefined);
  directoryTails.set(cwd, tail);
  void tail.then(() => {
    if (directoryTails.get(cwd) === tail) directoryTails.delete(cwd);
  });
  return current;
}

async function runTrackedWrite(args: string[], options: ProcessOptions): Promise<ProcessResult> {
  // A fetch only moves remote-tracking refs: no working tree, index or local
  // branch changes, so it invalidates nothing. Background fetches run every
  // few seconds with several agents and used to empty every read cache.
  if (args[0] === 'fetch') return executeRaw('git', args, options);
  // Bump on both sides of the write so a read that started before it ends,
  // or while it ran, is never reused afterwards by the read-side caches.
  bumpWriteGeneration(options.cwd);
  try {
    return await workIn(options.cwd, () => executeRaw('git', args, options));
  } finally {
    bumpWriteGeneration(options.cwd);
  }
}

// Non-git commands (shell, gh CLI, etc.) — unchanged from original.
const processPool = createConcurrencyLimiter(6);

/**
 * Execute a read-only git command with --no-optional-locks.
 * Uses a high-concurrency pool since reads don't contend for locks.
 */
export async function gitRead(
  args: string[],
  options: ProcessOptions = {},
): Promise<ProcessResult> {
  return readPool(() => executeRaw('git', ['--no-optional-locks', ...args], options));
}

/**
 * Execute a mutating git command through the write pool.
 */
export async function gitWrite(
  args: string[],
  options: ProcessOptions = {},
): Promise<ProcessResult> {
  // Wait for this directory's turn before taking a pool slot, so queued writes
  // to one busy directory never hold slots other directories could use.
  // `worktree` commands run from the main checkout but write other worktrees,
  // so they do not queue behind (or block) that checkout's own writes.
  const directory = args[0] === 'worktree' ? undefined : options.cwd;
  return serializeByDirectory(directory, () => writePool(() => runTrackedWrite(args, options)));
}

/**
 * Run an in-process (gitoxide) write as if it were a `gitWrite`: it takes a
 * write-pool slot and bumps the write generation of `cwd` on both sides, so
 * the read caches never serve a result from before it. Like the CLI
 * `worktree` commands, it is not serialized behind `cwd`'s other writes.
 */
export async function nativeGitWrite<T>(cwd: string, work: () => Promise<T>): Promise<T> {
  return writePool(async () => {
    bumpWriteGeneration(cwd);
    try {
      return await work();
    } finally {
      bumpWriteGeneration(cwd);
    }
  });
}

/**
 * Execute a network git command (push, pull, fetch) through its own pool.
 * Like gitWrite it bumps the write generation of `cwd` (push and pull move
 * refs or the working tree; fetch does not count), but it never competes with
 * local writes for a slot.
 */
export async function gitNetwork(
  args: string[],
  options: ProcessOptions = {},
): Promise<ProcessResult> {
  return networkPool(() => runTrackedWrite(args, options));
}

// Writes are counted per working directory: a commit in one worktree must not
// invalidate the cached status of every other worktree on the runner (with
// several agents that kept every read waiting for a fresh scan). A write with
// no directory bumps the global counter, which every directory sees.
let globalWriteGeneration = 0;
const directoryWriteGenerations = new Map<string, number>();

function bumpWriteGeneration(cwd: string | undefined): void {
  if (!cwd) {
    globalWriteGeneration++;
    return;
  }
  const directory = resolve(cwd);
  directoryWriteGenerations.set(directory, (directoryWriteGenerations.get(directory) ?? 0) + 1);
}

/**
 * Stop tracking writes for a directory that is gone (a removed worktree), so
 * the map does not keep one entry per directory ever written. Its count moves
 * into the global counter, which keeps every generation monotonic (a
 * recreated directory never sees an old generation again); the price is one
 * fresh read per cached directory.
 */
export function forgetGitWriteGeneration(cwd: string): void {
  const directory = resolve(cwd);
  const generation = directoryWriteGenerations.get(directory);
  if (generation === undefined) return;
  directoryWriteGenerations.delete(directory);
  globalWriteGeneration += generation + 1;
}

/**
 * Monotonic counter bumped around every local git write (and every network
 * command but `fetch`) made in `cwd`, or anywhere when `cwd` is omitted.
 * Read-side caches record it when a read starts and only reuse that read
 * while it is unchanged, so a result computed before a stage/commit/checkout
 * in that directory is never served after it. Changes another directory makes
 * to shared refs are picked up by the caches' background revalidation.
 */
export function getGitWriteGeneration(cwd?: string): number {
  if (cwd === undefined) {
    let total = globalWriteGeneration;
    for (const generation of directoryWriteGenerations.values()) total += generation;
    return total;
  }
  return globalWriteGeneration + (directoryWriteGenerations.get(resolve(cwd)) ?? 0);
}

/**
 * Execute a command asynchronously with proper error handling.
 * Respects the global concurrency pool unless options.skipPool is set.
 */
export async function execute(
  command: string,
  args: string[],
  options: ProcessOptions = {},
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  if (options.skipPool) {
    options.onStart?.();
    return workIn(options.cwd, () => executeRaw(command, args, options));
  }
  return processPool(() => {
    options.onStart?.();
    return workIn(options.cwd, () => executeRaw(command, args, options));
  });
}

async function executeRaw(
  command: string,
  args: string[],
  options: ProcessOptions,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  options.signal?.throwIfAborted();
  try {
    if (hasBun) return await executeRawBun(command, args, options);
    return await executeRawNode(command, args, options);
  } catch (error) {
    // A spawn into a directory that no longer exists (a deleted worktree or
    // project folder) fails with `ENOENT … uv_spawn '<command>'`, which reads
    // as "the command is not installed". Only checked after a spawn fails.
    const cwd = options.cwd;
    if (
      cwd &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT' &&
      !existsSync(cwd)
    ) {
      throw new Error(`Working directory does not exist (${command}): ${cwd}`, { cause: error });
    }
    throw error;
  }
}

/**
 * Read a ReadableStream as text, enforcing a byte cap. Calls onOverflow (to
 * kill the process) and throws ProcessOutputTooLargeError once the cap is hit,
 * avoiding unbounded Buffer.concat for huge diffs.
 */
/** Bytes read so far across every stream of one command (stdout + stderr). */
interface OutputBudget {
  used: number;
  readonly max: number;
}

async function readStreamWithCap(
  stream: ReadableStream<Uint8Array>,
  budget: OutputBudget,
  onOverflow: () => void,
  onText: (text: string) => void = () => {},
): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  // Collected and joined once: `out += text` over thousands of chunks builds
  // a rope the engine may flatten (copy) more than once.
  const parts: string[] = [];
  const append = (text: string) => {
    if (!text) return;
    parts.push(text);
    onText(text);
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      budget.used += value.byteLength;
      if (budget.used > budget.max) {
        onOverflow();
        throw new ProcessOutputTooLargeError('stream', budget.max);
      }
      append(decoder.decode(value, { stream: true }));
    }
    append(decoder.decode());
    return parts.join('');
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
}

/**
 * A finished command's result. A non-zero exit throws ProcessExecutionError
 * (with stderr, else stdout, as the reason) unless `options.reject` is false.
 */
function commandResult(
  command: string,
  args: string[],
  options: ProcessOptions,
  result: ProcessResult,
): ProcessResult {
  const { stdout, stderr, exitCode } = result;
  if ((options.reject ?? true) && exitCode !== 0) {
    throw new ProcessExecutionError(
      stderr.trim() || stdout.trim() || `Command failed: ${command} ${args.join(' ')}`,
      exitCode,
      stdout,
      stderr,
      `${command} ${args.join(' ')}`,
    );
  }
  return result;
}

/** Bun-optimized path using Bun.spawn */
async function executeRawBun(
  command: string,
  args: string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  const proc = Bun.spawn([command, ...args], {
    cwd: options.cwd,
    env: processEnvFor(command, args, options.env),
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: options.stdin != null ? new Blob([options.stdin]) : undefined,
    detached: wantsProcessGroup(options),
  });
  const grouped = wantsProcessGroup(options);
  const endGroupAtExit = wantsGroupEndAtExit(options);
  const tree = wantsTreeKill(options);
  let treeKilled = false;
  const kill = () => {
    if (grouped) killGroup(proc.pid, options.groupSignal);
    else if (!tree) proc.kill();
    else if (!treeKilled && proc.exitCode === null) {
      treeKilled = true;
      killWindowsTree(proc.pid, () => proc.kill());
    }
  };
  // Settles once the command has exited and nothing holds its pipes any more.
  let drained: Promise<unknown> = proc.exited;
  // In a group, what the command left in the background dies with it: that
  // also closes the pipes those children inherited, so the reads below end.
  const exited = endGroupAtExit
    ? proc.exited.then((code) => {
        killGroup(proc.pid);
        return code;
      })
    : proc.exited;

  const timeoutMs = resolveTimeoutMs(options);
  const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  try {
    // Read streams BEFORE awaiting exit to avoid race condition.
    // In Bun, once proc.exited resolves the ReadableStreams may already be
    // closed/drained, causing read failures and ECONNRESET on the HTTP side.
    // A cap of 0 disables it.
    // One budget for stdout and stderr together, like the Node path.
    const budget: OutputBudget = {
      used: 0,
      max: maxBytes > 0 ? maxBytes : Number.POSITIVE_INFINITY,
    };
    const readCapped = (stream: ReadableStream<Uint8Array>, onText?: (text: string) => void) =>
      readStreamWithCap(stream, budget, kill, onText);

    const [stdout, stderr, exitCode] = await runAsync(
      async (signal) => {
        const abort = kill;
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        try {
          const work = [
            readCapped(proc.stdout),
            readCapped(proc.stderr, options.onStderr),
            exited,
          ] as const;
          drained = Promise.allSettled(work);
          return await Promise.all(work);
        } finally {
          signal.removeEventListener('abort', abort);
        }
      },
      {
        signal: options.signal,
        timeoutMs,
        timeoutError: () =>
          new Error(`Command timed out after ${timeoutMs}ms: ${command} ${args.join(' ')}`),
      },
    );

    return commandResult(command, args, options, { stdout, stderr, exitCode });
  } finally {
    // Also covers read failures and cancellation before the async body starts.
    if (endGroupAtExit || proc.exitCode === null) kill();
    if (treeKilled) await settledWithin(drained, TREE_EXIT_WAIT_MS);
    else if (options.awaitEndOnCancel) await settledWithin(proc.exited, TREE_EXIT_WAIT_MS);
  }
}

/** Node.js fallback using child_process.spawn (used by vitest) */
async function executeRawNode(
  command: string,
  args: string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  const timeoutMs = resolveTimeoutMs(options);
  const maxBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const grouped = wantsProcessGroup(options);

  return waitFor(
    (resolve, reject) => {
      const proc = spawn(command, args, {
        cwd: options.cwd,
        env: processEnvFor(command, args, options.env),
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: grouped,
      });
      const kill = () => {
        if (grouped) killGroup(proc.pid, options.groupSignal);
        else if (wantsTreeKill(options)) killWindowsTree(proc.pid, () => proc.kill());
        else proc.kill();
      };
      // Kill what the command left behind as soon as it exits, so the pipes
      // its background children hold close and 'close' fires.
      if (wantsGroupEndAtExit(options)) proc.on('exit', () => killGroup(proc.pid));

      if (options.stdin != null) {
        proc.stdin.write(options.stdin);
        proc.stdin.end();
      } else {
        proc.stdin.end();
      }

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let totalBytes = 0;
      let overflowed = false;
      const onChunk = (chunk: Buffer, chunks: Buffer[]) => {
        if (overflowed) return;
        chunks.push(chunk);
        totalBytes += chunk.byteLength;
        if (maxBytes > 0 && totalBytes > maxBytes) {
          overflowed = true;
          kill();
          reject(new ProcessOutputTooLargeError(`${command} ${args.join(' ')}`, maxBytes));
        }
      };
      proc.stdout.on('data', (chunk: Buffer) => onChunk(chunk, stdoutChunks));
      const stderrDecoder = new TextDecoder();
      proc.stderr.on('data', (chunk: Buffer) => {
        onChunk(chunk, stderrChunks);
        if (!overflowed && options.onStderr) {
          const text = stderrDecoder.decode(chunk, { stream: true });
          if (text) options.onStderr(text);
        }
      });

      proc.on('close', (code) => {
        if (overflowed) return;
        const stdout = Buffer.concat(stdoutChunks).toString();
        const stderr = Buffer.concat(stderrChunks).toString();
        const exitCode = code ?? 1;

        const shouldReject = options.reject ?? true;
        if (shouldReject && exitCode !== 0) {
          const reason = stderr.trim() || stdout.trim();
          reject(
            new ProcessExecutionError(
              reason || `Command failed: ${command} ${args.join(' ')}`,
              exitCode,
              stdout,
              stderr,
              `${command} ${args.join(' ')}`,
            ),
          );
          return;
        }

        resolve({ stdout, stderr, exitCode });
      });

      proc.on('error', (err) => {
        reject(err);
      });
      return () => {
        if (wantsGroupEndAtExit(options) || (proc.exitCode === null && !proc.killed)) kill();
      };
    },
    {
      signal: options.signal,
      timeoutMs,
      timeoutError: () =>
        new Error(`Command timed out after ${timeoutMs}ms: ${command} ${args.join(' ')}`),
    },
  );
}

/**
 * Execute a command synchronously (use sparingly, only for startup checks)
 */
export function executeSync(
  command: string,
  args: string[],
  options: ProcessOptions = {},
): { stdout: string; stderr: string; exitCode: number } {
  let stdout: string;
  let stderr: string;
  let exitCode: number;

  if (hasBun) {
    const result = Bun.spawnSync([command, ...args], {
      cwd: options.cwd,
      env: processEnvFor(command, args, options.env),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    stdout = result.stdout.toString();
    stderr = result.stderr.toString();
    exitCode = result.exitCode ?? 1;
  } else {
    const result = spawnSync(command, args, {
      cwd: options.cwd,
      env: processEnvFor(command, args, options.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    stdout = result.stdout?.toString() ?? '';
    stderr = result.stderr?.toString() ?? '';
    exitCode = result.status ?? 1;
  }

  return commandResult(command, args, options, { stdout, stderr, exitCode });
}

/**
 * Execute command with logging for debugging
 */
export async function executeWithLogging(
  command: string,
  args: string[],
  options: ProcessOptions = {},
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const start = Date.now();
  const argsStr = args.join(' ');
  log.debug('exec start', { command: `${command} ${argsStr}`, cwd: options.cwd });

  try {
    const result = await execute(command, args, options);
    log.debug('exec done', { command, ms: Date.now() - start });
    return result;
  } catch (error) {
    log.error('exec failed', { command, ms: Date.now() - start, error: String(error) });
    throw error;
  }
}

/**
 * Execute a command returning ResultAsync instead of throwing
 */
export function executeResult(
  command: string,
  args: string[],
  options: ProcessOptions = {},
): ResultAsync<ProcessResult, DomainError> {
  return ResultAsync.fromPromise(execute(command, args, options), (error) => {
    if (error instanceof ProcessExecutionError) {
      return processError(error.message, error.exitCode, error.stderr);
    }
    return internal(String(error));
  });
}
