/**
 * What both spawn backends (`spawn-bun.ts`, `spawn-node.ts`) share: the
 * options and result of a command, its environment, its errors and how it is
 * killed. `process.ts` reaches the backend through the `#spawn` import, which
 * resolves to the Bun one under Bun and to the Node one under Node and scriptc
 * (the `imports` map of `packages/core/package.json`).
 */
import { spawn } from 'node:child_process';
import { posix } from 'node:path';

import { buildChildEnv, scrubSensitiveEnv, type ChildEnv } from '@funny/shared/lib/child-env';

/** A process environment: `process.env`'s shape without `NodeJS.*` types. */
export type ProcessEnv = ChildEnv;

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
  inherited: ProcessEnv = process.env,
  platform: string = process.platform,
): ProcessEnv {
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

export function processEnvFor(command: string, overrides?: Record<string, string>): ProcessEnv {
  if (command === 'git') return buildProcessEnv(overrides);
  return buildChildEnv(overrides);
}

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** The deadline `runAsync` enforces: undefined (none) when the caller passed 0. */
export function resolveTimeoutMs(options: ProcessOptions): number | undefined {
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
export const TREE_EXIT_WAIT_MS = 2_000;

export function wantsTreeKill(options: ProcessOptions): boolean {
  return options.awaitEndOnCancel === true && process.platform === 'win32';
}

/**
 * Ends `pid` and its descendants. The parent must still be alive: taskkill
 * finds the descendants through it. `fallback` runs when taskkill cannot.
 */
export function killWindowsTree(pid: number | undefined, fallback: () => void): void {
  if (!pid) return;
  spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    .on('error', fallback)
    .on('exit', (code) => {
      if (code !== 0) fallback();
    });
}

/** Resolves when `work` settles, or after `ms`. */
export async function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([work.catch(() => {}), deadline]);
  clearTimeout(timer);
}

/** Whether `options` asks for a process group this platform can give. */
export function wantsProcessGroup(options: ProcessOptions): boolean {
  return Boolean(options.killProcessGroup) && process.platform !== 'win32';
}

/** Whether the group also dies when its command exits by itself. */
export function wantsGroupEndAtExit(options: ProcessOptions): boolean {
  return options.killProcessGroup === true && process.platform !== 'win32';
}

/**
 * SIGKILL the process group led by `pid`, a child spawned detached (so its
 * group id is its own pid, never this process's group). A group already gone
 * is fine.
 */
export function killGroup(pid: number | undefined): void {
  if (!pid || pid <= 1 || pid === process.pid) return;
  try {
    process.kill(-pid, 'SIGKILL');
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

/**
 * A finished command's result. A non-zero exit throws ProcessExecutionError
 * (with stderr, else stdout, as the reason) unless `options.reject` is false.
 */
export function commandResult(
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

/** One backend's way to run a command: `#spawn` picks it at build time. */
export type SpawnCommand = (
  command: string,
  args: string[],
  options: ProcessOptions,
) => Promise<ProcessResult>;

/** One backend's way to run a command synchronously. */
export type SpawnCommandSync = (
  command: string,
  args: string[],
  options: ProcessOptions,
) => ProcessResult;
