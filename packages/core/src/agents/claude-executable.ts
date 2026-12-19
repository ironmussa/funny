/**
 * The Claude Code executable a runner uses (openspec `claude-cli-from-host`).
 *
 * One function decides it for agent runs, helper generations, sign-in and
 * `claude mcp`. The copy packaged with the Claude Agent SDK is never used.
 *
 * Candidates, in order:
 *   1. `CLAUDE_BINARY_PATH` (set and missing is an error, never a fall-through);
 *   2. `claude` beside a standalone funny executable;
 *   3. the user's own install: `PATH` without funny's own directory, then the
 *      common install locations;
 *   4. funny's own install under `<data dir>/provider-tools`.
 *
 * Without an explicit path, the first candidate at or above the supported
 * minimum is used; when none is, the first one found.
 */

import { spawnSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

import {
  CLAUDE_CODE_MIN_VERSION,
  claudeCodeVersionMeets,
  parseClaudeCodeVersion,
} from '@funny/shared/claude-code-version';
import { standaloneAssetsDir } from '@funny/shared/lib/standalone-assets';
import { claudeModelMinClaudeCode, type ModelDefinition } from '@funny/shared/models';
import { err, ok, type Result } from 'neverthrow';

export type ClaudeExecutableSource = 'env' | 'beside-executable' | 'user' | 'funny';

export interface ClaudeExecutable {
  /** The file itself, symlinks resolved. */
  path: string;
  /** `x.y.z`, or null when the executable did not answer `--version`. */
  version: string | null;
  source: ClaudeExecutableSource;
  /** An earlier candidate passed over because it is older than the minimum. */
  skipped?: { path: string; version: string | null; source: ClaudeExecutableSource };
}

export interface ClaudeExecutableError {
  kind: 'missing';
  /** The `CLAUDE_BINARY_PATH` that names no file. */
  triedPath?: string;
}

export interface ClaudeExecutableInputs {
  env?: Record<string, string | undefined>;
  /** funny's data directory (`FUNNY_DATA_DIR`, else `~/.funny`). */
  dataDir?: string;
  /** The assets folder of a standalone executable, or null. */
  assetsDir?: string | null;
  home?: string;
  platform?: NodeJS.Platform;
  /** The oldest supported version. */
  minimum?: string;
  /** Install locations tried after `PATH` (the platform's usual ones by default). */
  commonLocations?: string[];
  /** What the executable prints for `--version`, or null when it does not answer. */
  probeVersion?: (path: string) => string | null;
}

const PROBE_TIMEOUT_MS = 10_000;

/** `--version` of an executable, cached by the file's identity. */
const versionCache = new Map<string, string | null>();
let lastReported: string | null = null;
let observer: ((executable: ClaudeExecutable) => void) | null = null;

/** Called with the first resolved executable and with each one that differs from the last. */
export function observeClaudeExecutable(fn: ((executable: ClaudeExecutable) => void) | null): void {
  observer = fn;
}

/**
 * Forget probed versions (a status read, or after an install). The observer
 * still hears only of a change: a re-probe that finds the same executable
 * reports nothing.
 */
export function resetClaudeExecutableCache(): void {
  versionCache.clear();
}

/** Tests: also forget the last reported executable, so the next resolution reports again. */
export function forgetReportedClaudeExecutable(): void {
  lastReported = null;
}

function runVersion(path: string): string | null {
  try {
    const result = spawnSync(path, ['--version'], {
      timeout: PROBE_TIMEOUT_MS,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    if (result.error || result.status !== 0) return null;
    return result.stdout;
  } catch {
    return null;
  }
}

function fileAt(path: string): string | null {
  try {
    const real = realpathSync(path);
    return statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

function versionOf(path: string, probe: (path: string) => string | null): string | null {
  let key = path;
  try {
    const stat = statSync(path);
    key = `${path}\0${stat.mtimeMs}\0${stat.size}`;
  } catch {
    return null;
  }
  const cached = versionCache.get(key);
  if (cached !== undefined) return cached;
  const output = probe(path);
  const version = output === null ? null : parseClaudeCodeVersion(output);
  versionCache.set(key, version);
  return version;
}

function samePath(a: string, b: string): boolean {
  if (resolve(a) === resolve(b)) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function commonLocations(
  env: Record<string, string | undefined>,
  home: string,
  windows: boolean,
  name: string,
): string[] {
  if (!windows) {
    return [
      '/usr/local/bin/claude',
      '/usr/bin/claude',
      join(home, '.local', 'bin', 'claude'),
      join(home, '.claude', 'local', 'claude'),
    ];
  }
  const out: string[] = [];
  const { LOCALAPPDATA: local, APPDATA: roaming, USERPROFILE: profile } = env;
  if (local) out.push(join(local, 'Programs', 'claude', name), join(local, 'claude', name));
  if (roaming) out.push(join(roaming, 'claude', name), join(roaming, 'npm', name));
  if (profile) {
    out.push(join(profile, '.local', 'bin', name), join(profile, '.claude', 'local', name));
  }
  return out;
}

interface Candidate {
  path: string;
  source: ClaudeExecutableSource;
}

function report(executable: ClaudeExecutable): ClaudeExecutable {
  const key = `${executable.path}\0${executable.version}\0${executable.source}`;
  if (key !== lastReported) {
    lastReported = key;
    observer?.(executable);
  }
  return executable;
}

/** The inputs with their defaults applied. */
interface Resolved {
  env: Record<string, string | undefined>;
  home: string;
  windows: boolean;
  name: string;
  minimum: string;
  probe: (path: string) => string | null;
  funnyRoot: string;
  assetsDir: string | null;
  commonLocations: string[] | undefined;
}

function withDefaults(inputs: ClaudeExecutableInputs): Resolved {
  const env = inputs.env ?? process.env;
  const home = inputs.home ?? homedir();
  const windows = (inputs.platform ?? process.platform) === 'win32';
  const dataDir =
    inputs.dataDir ?? (env.FUNNY_DATA_DIR ? resolve(env.FUNNY_DATA_DIR) : join(home, '.funny'));
  return {
    env,
    home,
    windows,
    name: windows ? 'claude.exe' : 'claude',
    minimum: inputs.minimum ?? CLAUDE_CODE_MIN_VERSION,
    probe: inputs.probeVersion ?? runVersion,
    funnyRoot: join(dataDir, 'provider-tools', 'node_modules'),
    assetsDir: inputs.assetsDir === undefined ? standaloneAssetsDir() : inputs.assetsDir,
    commonLocations: inputs.commonLocations,
  };
}

/** funny's own install under `<data dir>/provider-tools`. */
function funnyInstall(r: Resolved): string | null {
  const bin = join(r.funnyRoot, '.bin');
  return (
    fileAt(join(bin, r.name)) ??
    fileAt(join(bin, 'claude')) ??
    // The package's `bin` is this file on every platform.
    fileAt(join(r.funnyRoot, '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'))
  );
}

/**
 * The user's own install: `PATH` without funny's directory, then the usual
 * locations. A link into funny's own install is funny's, not the user's.
 */
function userInstall(r: Resolved, funny: string | null): string | null {
  const funnyBin = join(r.funnyRoot, '.bin');
  const onPath = (r.env.PATH ?? '')
    .split(delimiter)
    .filter((dir) => dir && !samePath(dir, funnyBin))
    .map((dir) => join(dir, r.name));
  const usual = r.commonLocations ?? commonLocations(r.env, r.home, r.windows, r.name);
  for (const location of [...onPath, ...usual]) {
    const file = fileAt(location);
    if (file && file !== funny) return file;
  }
  return null;
}

/** The candidates after an explicit path, in order, each file once. */
function candidatesOf(r: Resolved): Candidate[] {
  const funny = funnyInstall(r);
  const found: (Candidate | null)[] = [
    r.assetsDir ? candidate(fileAt(join(r.assetsDir, r.name)), 'beside-executable') : null,
    candidate(userInstall(r, funny), 'user'),
    candidate(funny, 'funny'),
  ];
  const out: Candidate[] = [];
  for (const c of found) {
    if (c && !out.some((seen) => seen.path === c.path)) out.push(c);
  }
  return out;
}

function candidate(path: string | null, source: ClaudeExecutableSource): Candidate | null {
  return path ? { path, source } : null;
}

/** The first candidate at or above the minimum; when none is, the first one found. */
function choose(candidates: Candidate[], r: Resolved): ClaudeExecutable | null {
  let first: ClaudeExecutable | null = null;
  for (const c of candidates) {
    const version = versionOf(c.path, r.probe);
    const found: ClaudeExecutable = { ...c, version };
    if (version !== null && claudeCodeVersionMeets(version, r.minimum)) {
      return first ? { ...found, skipped: first } : found;
    }
    first ??= found;
  }
  return first;
}

export function resolveClaudeExecutable(
  inputs: ClaudeExecutableInputs = {},
): Result<ClaudeExecutable, ClaudeExecutableError> {
  const r = withDefaults(inputs);

  const explicit = r.env.CLAUDE_BINARY_PATH;
  if (explicit) {
    const file = fileAt(explicit);
    if (!file) return err({ kind: 'missing', triedPath: explicit });
    return ok(report({ path: file, version: versionOf(file, r.probe), source: 'env' }));
  }

  const chosen = choose(candidatesOf(r), r);
  return chosen ? ok(report(chosen)) : err({ kind: 'missing' });
}

/** What to tell a user when no executable was found. */
export function describeClaudeExecutableError(error: ClaudeExecutableError): string {
  return error.triedPath
    ? `Claude Code was not found: CLAUDE_BINARY_PATH is set to "${error.triedPath}" but that file does not exist.`
    : 'Claude Code was not found on this runner. Install it from the provider settings, or set CLAUDE_BINARY_PATH to its executable.';
}

/** Whether a resolved executable is older than the minimum funny supports (unknown versions are not). */
export function isClaudeExecutableOld(
  executable: Pick<ClaudeExecutable, 'version'>,
  minimum: string = CLAUDE_CODE_MIN_VERSION,
): boolean {
  return executable.version !== null && !claudeCodeVersionMeets(executable.version, minimum);
}

// ── Start rules ──────────────────────────────────────────────────

export type ClaudeCodeRefusal =
  | 'claude-code-missing'
  | 'claude-code-too-old-for-model'
  | 'claude-code-too-old-for-read-only';

/** A Claude start refused because of the executable. Its message is shown in the thread. */
export class ClaudeCodeStartError extends Error {
  constructor(
    readonly kind: ClaudeCodeRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'ClaudeCodeStartError';
  }
}

/** The refusal kind of an error a Claude start failed with, or null for any other error. */
export function claudeCodeRefusalOf(error: Error): ClaudeCodeRefusal | null {
  return error instanceof ClaudeCodeStartError ? error.kind : null;
}

/**
 * The executable a Claude start runs, or why it does not start:
 *   - no executable;
 *   - the model declares a minimum the executable is below (an unreadable
 *     version runs every model);
 *   - a read-only start on a version below the supported minimum, or unreadable:
 *     its isolation depends on options of the executable, so it fails closed.
 */
export function claudeExecutableForStart(
  start: { model?: string; readOnly?: boolean },
  resolved: Result<ClaudeExecutable, ClaudeExecutableError> = resolveClaudeExecutable(),
  minimum: string = CLAUDE_CODE_MIN_VERSION,
  /** The model table (tests); the Claude registry by default. */
  models?: Record<string, ModelDefinition>,
): Result<ClaudeExecutable, ClaudeCodeStartError> {
  if (resolved.isErr()) {
    return err(
      new ClaudeCodeStartError(
        'claude-code-missing',
        describeClaudeExecutableError(resolved.error),
      ),
    );
  }
  const executable = resolved.value;
  const { version } = executable;

  if (start.readOnly) {
    if (version === null) {
      return err(
        new ClaudeCodeStartError(
          'claude-code-too-old-for-read-only',
          `This thread may only read, and that needs Claude Code ${minimum} or newer: the version of ${executable.path} could not be read.`,
        ),
      );
    }
    if (!claudeCodeVersionMeets(version, minimum)) {
      return err(
        new ClaudeCodeStartError(
          'claude-code-too-old-for-read-only',
          `This thread may only read, and that needs Claude Code ${minimum} or newer: this runner has ${version} (${executable.path}). Update Claude Code on the runner.`,
        ),
      );
    }
  }

  const needs = start.model ? claudeModelMinClaudeCode(start.model, models) : undefined;
  if (needs && version !== null && !claudeCodeVersionMeets(version, needs)) {
    return err(
      new ClaudeCodeStartError(
        'claude-code-too-old-for-model',
        `Claude Code ${version} is too old for ${start.model}: it needs ${needs} or newer. Update Claude Code on the runner (${executable.path}).`,
      ),
    );
  }
  return ok(executable);
}
