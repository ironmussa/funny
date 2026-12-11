import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { createConcurrencyLimiter } from '@funny/shared/async';
import { processError, internal, type DomainError } from '@funny/shared/errors';
import { ResultAsync } from 'neverthrow';

// The spawn backend: Bun.spawn under Bun, child_process under Node and scriptc
// (the `imports` map of packages/core/package.json).
import { spawnCommand, spawnCommandSync } from '#spawn';

import { ProcessExecutionError, type ProcessOptions, type ProcessResult } from './process-spawn.js';

export {
  DEFAULT_MAX_OUTPUT_BYTES,
  LARGE_OUTPUT_BYTES,
  ProcessExecutionError,
  buildProcessEnv,
  type EnvOverrides,
  type ProcessOptions,
  type ProcessResult,
} from './process-spawn.js';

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
    return await executeRaw('git', args, options);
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
  if (options.skipPool) return executeRaw(command, args, options);
  return processPool(() => executeRaw(command, args, options));
}

async function executeRaw(
  command: string,
  args: string[],
  options: ProcessOptions,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  options.signal?.throwIfAborted();
  try {
    return await spawnCommand(command, args, options);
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
 * Execute a command synchronously (use sparingly, only for startup checks)
 */
export function executeSync(
  command: string,
  args: string[],
  options: ProcessOptions = {},
): ProcessResult {
  return spawnCommandSync(command, args, options);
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
  console.debug(`[exec] ${command} ${argsStr}`);

  try {
    const result = await execute(command, args, options);
    const duration = Date.now() - start;
    console.debug(`[exec] done ${command} (${duration}ms)`);
    return result;
  } catch (error) {
    const duration = Date.now() - start;
    console.error(`[exec] fail ${command} (${duration}ms)`, error);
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
