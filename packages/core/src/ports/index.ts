import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'fs';
import { dirname, isAbsolute, resolve } from 'path';

import type { FunnyPortGroup, FunnyProjectConfig } from '@funny/shared';
import { internal, type DomainError } from '@funny/shared/errors';
import { ResultAsync } from 'neverthrow';

import { resolveInCheckout } from '../git/checkout-path.js';
import { executeShell, executeSync } from '../git/process.js';
import { getWorktreeBasePaths } from '../git/worktree.js';
import { commandQueues, ordinal, type CommandQueues, type QueueRelease } from './command-queues.js';
import { loadProjectConfig } from './config-reader.js';
import { copyAndOverrideEnv, readAllocatedPorts } from './env-writer.js';
import { allocatePorts } from './port-allocator.js';
import {
  postCreateCommands,
  queueLimit,
  resolveSetupSettings,
  SETUP_QUEUE,
  type SetupSettings,
} from './setup-settings.js';
import { readWorktreePorts, worktreePortEnv, writeWorktreePorts } from './worktree-ports.js';

export { portVariables, readWorktreePorts, worktreePortEnv } from './worktree-ports.js';
export type { PortAllocation } from './port-allocator.js';
export {
  loadProjectConfig,
  readProjectConfig,
  worktreeSparseExclude,
  type LoadedProjectConfig,
} from './config-reader.js';
export { readProcfile } from './procfile-reader.js';
export { isPortAvailable, findAvailablePort, allocatePorts } from './port-allocator.js';
export { copyAndOverrideEnv, readAllocatedPorts } from './env-writer.js';
export type { SetupProgressFn } from './setup-progress.js';
export {
  CHECKS_QUEUE,
  SETUP_QUEUE,
  postCreateCommands,
  queueLimit,
  resolveSetupSettings,
  type PostCreateCommand,
  type SetupSettings,
} from './setup-settings.js';
export {
  commandQueues,
  createCommandQueues,
  ordinal,
  projectKey,
  type CommandQueues,
  type QueueRelease,
  type QueueRequest,
  type QueueSnapshot,
} from './command-queues.js';

import type { SetupProgressFn } from './setup-progress.js';

export interface SetupWorktreeResult {
  ports: Awaited<ReturnType<typeof allocatePorts>>;
  postCreateErrors: string[];
  /** The thread went away while a command waited for its place: the rest did not run. */
  cancelled: boolean;
  /** Command runs, retries included. */
  attempts: number;
}

export interface SetupWorktreeOptions {
  /** Asked when a command gets its place; true stops the setup before it runs. */
  isCancelled?: () => boolean | Promise<boolean>;
  /** Default: the runner's `commandQueues`. */
  queues?: CommandQueues;
  /** Told each command's place in its queue while it waits. */
  onQueuePosition?: (queue: string, position: number) => void;
  /** Told how long each command waited for its place (ms) and its queue. */
  onQueueWait?: (wait: { queue: string; ms: number; position: number; limit: number }) => void;
  /** Runs one command; default `executeShell`. Tests replace it. */
  run?: (cmd: string, cwd: string, timeoutMs: number) => Promise<void>;
  /** Probes a candidate port; default `isPortAvailable`. Tests replace it. */
  isPortAvailable?: (port: number) => Promise<boolean>;
}

const CLAUDE_PROJECT_ASSET_DIRS = ['.claude/commands', '.claude/skills'] as const;

/**
 * Full worktree setup: sync Claude assets, allocate ports, copy .env files,
 * run postCreate commands.
 * Reads .funny.json from the project root. No-op if no config exists.
 *
 * Each postCreate command waits for a place in its project queue first
 * (openspec worktree-setup-queue): the cheap steps before it never wait.
 */
export function setupWorktree(
  projectPath: string,
  worktreePath: string,
  onProgress?: SetupProgressFn,
  options: SetupWorktreeOptions = {},
): ResultAsync<SetupWorktreeResult, DomainError> {
  return ResultAsync.fromPromise(
    (async () => {
      syncClaudeProjectAssets(projectPath, worktreePath);

      const result: SetupWorktreeResult = {
        ports: [],
        postCreateErrors: [],
        cancelled: false,
        attempts: 0,
      };

      const config = readConfigStep(projectPath, result, onProgress);
      if (!config) return result;

      // 1. Port allocation + .env copy
      const env = await writeEnvFiles(projectPath, worktreePath, config, onProgress, options);
      result.ports = env.ports;
      result.postCreateErrors.push(...env.errors);

      // 2. Post-create commands (best-effort — failures are collected, not fatal)
      await runPostCreate(projectPath, worktreePath, config, result, onProgress, options);
      return result;
    })(),
    (err) => internal(`Worktree setup failed: ${err}`),
  );
}

interface WrittenEnvFiles {
  ports: SetupWorktreeResult['ports'];
  /** The files that were not written, and why. */
  errors: string[];
}

/**
 * The ports and `envFiles` step: with `portGroups`, the worktree gets its ports,
 * recorded for its commands and written in each file (one setup at a time, see
 * `onePortStepAtATime`); without, the files are copied.
 */
async function writeEnvFiles(
  projectPath: string,
  worktreePath: string,
  config: FunnyProjectConfig,
  onProgress: SetupProgressFn | undefined,
  options: SetupWorktreeOptions,
): Promise<WrittenEnvFiles> {
  const { portGroups = [], envFiles = [] } = config;
  if (portGroups.length === 0) {
    return { ports: [], errors: copyEnvFiles(projectPath, worktreePath, envFiles) };
  }
  onProgress?.('ports', 'Allocating ports', 'running');
  const written = await onePortStepAtATime(() =>
    allocateAndWritePorts(projectPath, worktreePath, portGroups, envFiles, options.isPortAvailable),
  );
  onProgress?.('ports', 'Allocating ports', 'completed');
  return written;
}

/**
 * Reads `.funny.json` and says so on the thread when something in it is
 * wrong. An invalid file is a setup failure (nothing of it runs), named with
 * its errors, so the worktree does not silently come up with no setup; a
 * warning only shows on the step.
 */
function readConfigStep(
  projectPath: string,
  result: SetupWorktreeResult,
  onProgress: SetupProgressFn | undefined,
): FunnyProjectConfig | null {
  const loaded = loadProjectConfig(projectPath);
  if (loaded.errors.length > 0) {
    const message = `.funny.json is ignored: ${loaded.errors.join('; ')}`;
    onProgress?.('config', 'Reading .funny.json', 'failed', message);
    result.postCreateErrors.push(message);
    return null;
  }
  if (loaded.warnings.length > 0) {
    const more = loaded.warnings.length > 1 ? ` (+${loaded.warnings.length - 1} more)` : '';
    onProgress?.('config', `.funny.json: ${loaded.warnings[0]}${more}`, 'completed');
  }
  return loaded.config;
}

/**
 * The port step reads the siblings' ports, probes candidates and then writes
 * this worktree's. Two setups interleaving between the read and
 * the write would both pick the same free port, so the step runs one at a
 * time in this process (it is short: no command runs inside it).
 */
let portStepTail: Promise<unknown> = Promise.resolve();
function onePortStepAtATime<T>(step: () => Promise<T>): Promise<T> {
  const run = portStepTail.then(step, step);
  portStepTail = run.catch(() => undefined);
  return run;
}

const envFileError = (relPath: string, error: DomainError) =>
  `${relPath} was not written: ${error.message}`;

async function allocateAndWritePorts(
  projectPath: string,
  worktreePath: string,
  portGroups: FunnyPortGroup[],
  envFiles: string[],
  isAvailable?: (port: number) => Promise<boolean>,
): Promise<WrittenEnvFiles> {
  const exclude = await collectSiblingPorts(projectPath, worktreePath, envFiles);
  const ports = await allocatePorts(portGroups, exclude, isAvailable);
  const errors: string[] = [];
  try {
    writeWorktreePorts(worktreePath, ports);
  } catch (error) {
    errors.push(`The worktree's ports were not recorded: ${error}`);
  }
  for (const relPath of envFiles) {
    const relevantVars = detectRelevantVars(projectPath, relPath, ports);
    const filtered = ports
      .map((a) => ({
        ...a,
        envVars: a.envVars.filter((v) => relevantVars.has(v)),
      }))
      .filter((a) => a.envVars.length > 0);

    if (filtered.length > 0) {
      const written = copyAndOverrideEnv(projectPath, worktreePath, relPath, filtered);
      if (written.isErr()) errors.push(envFileError(relPath, written.error));
    } else {
      // A file with none of the port variables is still the worktree's .env.
      errors.push(...copyEnvFiles(projectPath, worktreePath, [relPath]));
    }
  }
  return { ports, errors };
}

/**
 * Copies `envFiles` from the main checkout as they are, for the files no port
 * is written to. A file the worktree already has (tracked, or kept from an
 * earlier setup of a reused worktree) is left alone, and so is a path that
 * leaves the checkout, also through a link the branch tracks. Best-effort: one
 * unreadable file does not stop setup. Returns why a file was refused.
 */
function copyEnvFiles(projectPath: string, worktreePath: string, envFiles: string[]): string[] {
  const errors: string[] = [];
  for (const relPath of envFiles) {
    if (isAbsolute(relPath) || relPath.split(/[\\/]/).includes('..')) continue;
    const source = resolve(projectPath, relPath);
    const target = resolve(worktreePath, relPath);
    if (!existsSync(source) || existsSync(target)) continue;
    const inCheckout = resolveInCheckout(worktreePath, relPath);
    if (inCheckout.isErr()) {
      errors.push(envFileError(relPath, inCheckout.error));
      continue;
    }
    try {
      mkdirSync(dirname(inCheckout.value), { recursive: true });
      copyFileSync(source, inCheckout.value);
    } catch {
      // Best-effort, like the rest of the .env step.
    }
  }
  return errors;
}

async function runPostCreate(
  projectPath: string,
  worktreePath: string,
  config: FunnyProjectConfig,
  result: SetupWorktreeResult,
  onProgress: SetupProgressFn | undefined,
  options: SetupWorktreeOptions,
): Promise<void> {
  const settings = resolveSetupSettings(config);
  const run = options.run ?? runShell;
  for (const { cmd, queue } of postCreateCommands(config)) {
    const release = await waitForPlace(projectPath, cmd, queue, settings, onProgress, options);
    try {
      if (await options.isCancelled?.()) {
        result.cancelled = true;
        return;
      }
      const error = await runWithRetries(cmd, worktreePath, settings, run, result, onProgress);
      if (error) result.postCreateErrors.push(`"${cmd}": ${error}`);
    } finally {
      release();
    }
  }
}

async function runShell(cmd: string, cwd: string, timeout: number): Promise<void> {
  await executeShell(cmd, { cwd, timeout, env: worktreePortEnv(cwd) });
}

/** Wait for `cmd`'s place in its project queue, shown as its `queue:<cmd>` step while it waits. */
async function waitForPlace(
  projectPath: string,
  cmd: string,
  queue: string,
  settings: SetupSettings,
  onProgress: SetupProgressFn | undefined,
  options: SetupWorktreeOptions,
): Promise<QueueRelease> {
  const limit = queueLimit(settings, queue);
  const step = `queue:${cmd}`;
  const started = Date.now();
  let waitedAt = 0;
  const release = await (options.queues ?? commandQueues).acquire({
    project: projectPath,
    queue,
    limit,
    onPosition: (position) => {
      waitedAt ||= position;
      options.onQueuePosition?.(queue, position);
      onProgress?.(step, waitingLabel(queue, position), 'running');
    },
  });
  if (waitedAt) onProgress?.(step, waitingLabel(queue, waitedAt), 'completed');
  options.onQueueWait?.({ queue, ms: Date.now() - started, position: waitedAt, limit });
  return release;
}

/** Run `cmd`, again up to `retries` times while it fails; the last error, or null. */
async function runWithRetries(
  cmd: string,
  cwd: string,
  settings: SetupSettings,
  run: (cmd: string, cwd: string, timeoutMs: number) => Promise<void>,
  result: SetupWorktreeResult,
  onProgress: SetupProgressFn | undefined,
): Promise<string | null> {
  const stepId = `cmd:${cmd}`;
  const total = settings.retries + 1;
  let lastError: string | null = null;
  for (let attempt = 1; attempt <= total; attempt++) {
    const label = attempt === 1 ? cmd : `${cmd} (attempt ${attempt}/${total})`;
    onProgress?.(stepId, label, 'running');
    result.attempts += 1;
    try {
      await run(cmd, cwd, settings.timeoutMs);
      onProgress?.(stepId, label, 'completed');
      return null;
    } catch (err) {
      lastError = String(err);
      onProgress?.(stepId, label, 'failed', lastError);
    }
  }
  return lastError;
}

function waitingLabel(queue: string, position: number): string {
  const what = queue === SETUP_QUEUE ? 'setup' : `the ${queue} queue`;
  return `Waiting for ${what} (${ordinal(position)} in queue)`;
}

// Keep backward-compatible export
export const allocateWorktreePorts = setupWorktree;

/**
 * Copy the project checkout's Claude commands and skills that the worktree's
 * branch does not track (a gitignored `.claude/skills`, say) into the worktree.
 * What the branch tracks comes from its own checkout and is never overwritten:
 * a copy would dirty the worktree, and a factory retry then refuses to remove
 * it ("could not be removed without losing work").
 */
export function syncClaudeProjectAssets(projectPath: string, worktreePath: string): void {
  let tracked: ReadonlySet<string> | undefined;
  for (const relPath of CLAUDE_PROJECT_ASSET_DIRS) {
    const source = resolve(projectPath, relPath);
    if (!existsSync(source)) continue;
    tracked ??= trackedAssetPaths(worktreePath);
    const branchTracks = tracked;

    // The branch may track `.claude` as a link to a folder outside the worktree.
    if (resolveInCheckout(worktreePath, relPath).isErr()) continue;
    const destination = resolve(worktreePath, relPath);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(source, destination, {
      recursive: true,
      force: true,
      errorOnExist: false,
      dereference: false,
      filter: (src, dest) => !branchTracks.has(dest) && !keepsDestinationLink(src, dest),
    });
  }
}

/** The absolute paths of the Claude assets the worktree's index tracks; none outside a repository. */
function trackedAssetPaths(worktreePath: string): ReadonlySet<string> {
  try {
    const { stdout, exitCode } = executeSync(
      'git',
      ['ls-files', '-z', '--', ...CLAUDE_PROJECT_ASSET_DIRS],
      { cwd: worktreePath, reject: false },
    );
    if (exitCode !== 0) return new Set();
    return new Set(
      stdout
        .split('\0')
        .filter(Boolean)
        .map((p) => resolve(worktreePath, p)),
    );
  } catch {
    return new Set();
  }
}

/**
 * Whether the link `src` must not be copied over `dest` because `dest` is
 * already a link that works.
 *
 * - The checkout already has it (the links are tracked): `cpSync` would
 *   rewrite the relative link as an absolute one into the project, so the
 *   worktree shows it as modified, and a factory retry refuses to remove it.
 * - An earlier sync made it: the worktree is synced again on every agent start,
 *   and `cpSync` refuses to copy a link over one that resolves to the same
 *   directory (EINVAL, "subdirectory of self"), which stopped the rest of
 *   the sync.
 */
function keepsDestinationLink(src: string, dest: string): boolean {
  try {
    if (!lstatSync(src).isSymbolicLink() || !lstatSync(dest).isSymbolicLink()) return false;
    realpathSync(dest);
    return true;
  } catch {
    // A missing destination or a dangling link: let cpSync copy it.
    return false;
  }
}

/**
 * Check which port-related env vars already exist in the source .env file.
 * Only those vars will be overridden in the worktree copy.
 */
function detectRelevantVars(
  projectPath: string,
  relativeEnvPath: string,
  allocations: { envVars: string[] }[],
): Set<string> {
  const allPortVars = new Set<string>();
  for (const a of allocations) {
    for (const v of a.envVars) allPortVars.add(v);
  }

  const envPath = resolve(projectPath, relativeEnvPath);
  if (!existsSync(envPath)) return allPortVars; // New file — write all

  const content = readFileSync(envPath, 'utf-8');
  const found = new Set<string>();

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const varName = trimmed.slice(0, eqIdx).trim();
    if (allPortVars.has(varName)) found.add(varName);
  }

  return found;
}

async function collectSiblingPorts(
  projectPath: string,
  currentWorktreePath: string,
  envFiles: string[],
): Promise<Set<number>> {
  const ports = new Set<number>();

  // Worktrees made before FUNNY_WORKTREE_ROOT was set still hold ports.
  for (const worktreeBase of getWorktreeBasePaths(projectPath)) {
    for (const siblingPath of listSiblingWorktrees(worktreeBase, currentWorktreePath)) {
      for (const p of readAllocatedPorts(siblingPath, envFiles)) ports.add(p);
      for (const { port } of readWorktreePorts(siblingPath)) ports.add(port);
    }
  }

  return ports;
}

/** The other worktree folders of a base. Best-effort: an unreadable base lists none. */
function listSiblingWorktrees(worktreeBase: string, currentWorktreePath: string): string[] {
  if (!existsSync(worktreeBase)) return [];
  try {
    return readdirSync(worktreeBase, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => resolve(worktreeBase, entry.name))
      .filter((siblingPath) => siblingPath !== currentWorktreePath);
  } catch {
    return [];
  }
}
