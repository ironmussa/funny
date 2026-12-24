/**
 * Native git module loader with graceful fallback.
 *
 * Attempts to load @funny/native-git (Rust/NAPI-RS + gitoxide) on first call.
 * Falls back to null when the native module is unavailable (unsupported platform,
 * missing binary, build failure), letting callers use the CLI-based implementation.
 *
 * Heavy I/O operations (status, diff) are throttled through a concurrency pool
 * to avoid saturating the disk when many worktrees are polled simultaneously.
 */

import { createConcurrencyLimiter } from '@funny/shared/async';

import { createCheckoutScanner } from './checkout-scan.js';

export interface NativeGitStatusSummary {
  dirtyFileCount: number;
  unpushedCommitCount: number;
  unpulledCommitCount: number;
  hasRemoteBranch: boolean;
  isMergedIntoBase: boolean;
  linesAdded: number;
  linesDeleted: number;
}

/** The walk of the native graph log; see `nativeGraphWalk` in log.ts. */
export interface NativeGraphLogOptions {
  limit: number;
  skip: number;
  revisions: string[];
  refPrefixes: string[];
  excludeRefs: string[];
  includeHead: boolean;
  worktreeHeads: boolean;
}

/** One commit of the native graph log, with git's `%`-placeholders' values. */
export interface NativeGraphLogEntry {
  hash: string;
  shortHash: string;
  author: string;
  authorEmail: string;
  /** Seconds since the epoch. */
  authoredAt: number;
  committer: string;
  committerEmail: string;
  committedAt: string;
  parentHashes: string[];
  /** `%D` with `--decorate=full`. */
  decoration: string;
  subject: string;
  body: string;
}

/** What may have changed in a checkout, from gitoxide's repository monitor. */
export interface NativeRepositoryChange {
  references: boolean;
  index: boolean;
  operations: boolean;
  layout: boolean;
  configuration: boolean;
  errors: string[];
  recoveryPending: boolean;
}

export interface NativeRepositoryMonitor {
  close(): void;
}

export interface NativeWorktreeEntry {
  path: string;
  commit: string;
  /** Short branch name; absent when HEAD is detached. */
  branch?: string;
}

export interface NativeAddWorktreeOptions {
  branch: string;
  /** Create `branch` from `startPoint` (HEAD when absent); else it must exist. */
  createBranch: boolean;
  startPoint?: string;
}

export interface NativeAddWorktreeOutcome {
  /** False when only the git CLI can do it (hooks, upstream); nothing was written. */
  created: boolean;
  unsupportedReason?: string;
}

export interface NativeGitLogEntry {
  hash: string;
  shortHash: string;
  author: string;
  authoredAt: number;
  message: string;
  body?: string;
}

export interface NativeDiffSummaryResult {
  files: Array<{
    path: string;
    status: string;
    staged: boolean;
    additions: number;
    deletions: number;
  }>;
  total: number;
  truncated: boolean;
}

export interface NativeCommitFileEntry {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

export interface NativeBranchDetailedInfo {
  name: string;
  isLocal: boolean;
  isRemote: boolean;
}

export interface NativeListFilesOptions {
  includeIgnored?: boolean;
}

export interface NativeStashEntry {
  index: string;
  message: string;
  createdAt: number;
}

export interface NativeStashFileEntry {
  path: string;
  additions: number;
  deletions: number;
}

export interface NativeBlameHunk {
  startLine: number;
  lineCount: number;
  commitHash: string;
  shortHash: string;
  author: string;
  authoredAt: number;
  summary: string;
}

export interface NativeBlameResult {
  hunks: NativeBlameHunk[];
  blamedLineCount: number;
}

export interface NativeBranchSummaryResult {
  linesAdded: number;
  linesDeleted: number;
  unpushedCommitCount: number;
  unpulledCommitCount: number;
  hasRemoteBranch: boolean;
  isMergedIntoBase: boolean;
}

export interface NativeUncommittedStats {
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
}

interface NativeGitModule {
  ping(): string;
  getStatusSummary(
    worktreeCwd: string,
    baseBranch?: string | null,
    projectCwd?: string | null,
  ): Promise<NativeGitStatusSummary>;
  getDiffSummary(
    cwd: string,
    excludePatterns?: string[] | null,
    maxFiles?: number | null,
  ): Promise<NativeDiffSummaryResult>;
  getCurrentBranch(cwd: string): Promise<string | null>;
  listBranches(cwd: string): Promise<string[]>;
  getDefaultBranch(cwd: string): Promise<string | null>;
  getLog(cwd: string, limit?: number | null): Promise<NativeGitLogEntry[]>;
  /** Absent in a binary built before it existed. */
  getGraphLog?(cwd: string, options: NativeGraphLogOptions): Promise<NativeGraphLogEntry[]>;
  getCommitBody(cwd: string, hash: string): Promise<string>;
  getRemoteUrl(cwd: string): Promise<string | null>;
  listBranchesDetailed(cwd: string): Promise<NativeBranchDetailedInfo[]>;
  getSingleFileDiff(cwd: string, filePath: string, staged: boolean): Promise<string>;
  getFullContextFileDiff(cwd: string, filePath: string, staged: boolean): Promise<string>;
  getCommitFileDiff(cwd: string, hash: string, filePath: string): Promise<string>;
  getCommitFiles(cwd: string, hash: string): Promise<NativeCommitFileEntry[]>;
  /** Absent in a binary built before it existed. */
  getLocalOnlyHashes?(cwd: string, limit: number): Promise<string[]>;
  /** Absent in a binary built before it existed. */
  getUnpulledHashes?(cwd: string): Promise<string[]>;
  /** Absent in a binary built before it existed. */
  getUncommittedStats?(cwd: string): Promise<NativeUncommittedStats>;
  resetSoft(cwd: string): Promise<void>;
  listFiles(cwd: string, options?: NativeListFilesOptions | null): Promise<string[]>;
  getStashList(cwd: string): Promise<NativeStashEntry[]>;
  getStashShow(cwd: string, stashRef: string): Promise<NativeStashFileEntry[]>;
  getStashFileDiff(cwd: string, stashRef: string, filePath: string): Promise<string>;
  checkIgnore(cwd: string, paths: string[]): Promise<string[]>;
  listUnmergedFiles(cwd: string): Promise<string[]>;
  getRefFingerprint(cwd: string, extraRefs: string[]): Promise<string>;
  /** Absent in a binary built before it existed. */
  isAncestor?(cwd: string, ancestor: string, descendant: string): Promise<boolean>;
  /** Absent in a binary built before it existed. */
  monitorRepository?(
    cwd: string,
    onChange: (change: NativeRepositoryChange) => void,
  ): NativeRepositoryMonitor;
  /** Absent in a binary built before it existed. */
  monitoredRepositoryCount?(): number;
  listWorktrees(cwd: string): Promise<NativeWorktreeEntry[]>;
  /** Absent in a binary built before it existed. */
  addWorktree?(
    cwd: string,
    destination: string,
    options: NativeAddWorktreeOptions,
  ): Promise<NativeAddWorktreeOutcome>;
  /** Absent in a binary built before it existed. */
  removeWorktree?(cwd: string, worktreePath: string): Promise<void>;
  getBranchSummary(
    cwd: string,
    baseBranch: string,
    branch: string,
  ): Promise<NativeBranchSummaryResult>;
  blameFile(filePath: string): Promise<NativeBlameResult>;
  /** Absent in builds before the process-wide repository cache. */
  releaseIdleRepositories?(maxIdleMs?: number): number;
  cachedRepositoryCount?(): number;
}

// Heavy I/O ops (status scan, diff scan) — limit concurrent disk reads
const heavyPool = createConcurrencyLimiter(8);
// Lightweight ops (branch lookup, log) — higher concurrency since they're fast
const lightPool = createConcurrencyLimiter(20);

/**
 * One scan at a time per checkout. A scan stats every file, so several of one
 * checkout together (its status, diff and branch chips) only compete for the
 * same disk; one after another, the later ones find the metadata in memory. A
 * waiting scan holds no slot of `heavyPool`.
 */
const scanCheckout = createCheckoutScanner((work) => heavyPool(work));

let nativeModule: NativeGitModule | null = null;
let pooledModule: PooledNativeGitModule | null = null;
let loadAttempted = false;
let nativeLoadError: string | null = null;

/** Pooled wrapper that throttles native calls to avoid I/O saturation. */
export interface PooledNativeGitModule {
  ping(): string;
  getStatusSummary(
    worktreeCwd: string,
    baseBranch?: string | null,
    projectCwd?: string | null,
  ): Promise<NativeGitStatusSummary>;
  getDiffSummary(
    cwd: string,
    excludePatterns?: string[] | null,
    maxFiles?: number | null,
  ): Promise<NativeDiffSummaryResult>;
  getCurrentBranch(cwd: string): Promise<string | null>;
  listBranches(cwd: string): Promise<string[]>;
  getDefaultBranch(cwd: string): Promise<string | null>;
  getLog(cwd: string, limit?: number | null): Promise<NativeGitLogEntry[]>;
  /** Absent in a binary built before it existed. */
  getGraphLog?(cwd: string, options: NativeGraphLogOptions): Promise<NativeGraphLogEntry[]>;
  getCommitBody(cwd: string, hash: string): Promise<string>;
  getRemoteUrl(cwd: string): Promise<string | null>;
  listBranchesDetailed(cwd: string): Promise<NativeBranchDetailedInfo[]>;
  getSingleFileDiff(cwd: string, filePath: string, staged: boolean): Promise<string>;
  getFullContextFileDiff(cwd: string, filePath: string, staged: boolean): Promise<string>;
  getCommitFileDiff(cwd: string, hash: string, filePath: string): Promise<string>;
  getCommitFiles(cwd: string, hash: string): Promise<NativeCommitFileEntry[]>;
  /** Absent in a binary built before it existed. */
  getLocalOnlyHashes?(cwd: string, limit: number): Promise<string[]>;
  /** Absent in a binary built before it existed. */
  getUnpulledHashes?(cwd: string): Promise<string[]>;
  /** Absent in a binary built before it existed. */
  getUncommittedStats?(cwd: string): Promise<NativeUncommittedStats>;
  resetSoft(cwd: string): Promise<void>;
  listFiles(cwd: string, options?: NativeListFilesOptions | null): Promise<string[]>;
  getStashList(cwd: string): Promise<NativeStashEntry[]>;
  getStashShow(cwd: string, stashRef: string): Promise<NativeStashFileEntry[]>;
  getStashFileDiff(cwd: string, stashRef: string, filePath: string): Promise<string>;
  checkIgnore(cwd: string, paths: string[]): Promise<string[]>;
  listUnmergedFiles(cwd: string): Promise<string[]>;
  getRefFingerprint(cwd: string, extraRefs: string[]): Promise<string>;
  /** Absent in a binary built before it existed. */
  isAncestor?(cwd: string, ancestor: string, descendant: string): Promise<boolean>;
  /** Absent in a binary built before it existed. */
  monitorRepository?(
    cwd: string,
    onChange: (change: NativeRepositoryChange) => void,
  ): NativeRepositoryMonitor;
  listWorktrees(cwd: string): Promise<NativeWorktreeEntry[]>;
  /** Absent in a binary built before it existed. */
  addWorktree?(
    cwd: string,
    destination: string,
    options: NativeAddWorktreeOptions,
  ): Promise<NativeAddWorktreeOutcome>;
  /** Absent in a binary built before it existed. */
  removeWorktree?(cwd: string, worktreePath: string): Promise<void>;
  getBranchSummary(
    cwd: string,
    baseBranch: string,
    branch: string,
  ): Promise<NativeBranchSummaryResult>;
  blameFile(filePath: string): Promise<NativeBlameResult>;
}

function createPooledModule(mod: NativeGitModule): PooledNativeGitModule {
  return {
    ping: () => mod.ping(),
    getStatusSummary: (...args) =>
      scanCheckout(
        'status_summary',
        args[0],
        () => mod.getStatusSummary(...args),
        (summary) => summary.dirtyFileCount,
      ),
    getDiffSummary: (...args) =>
      scanCheckout(
        'diff_summary',
        args[0],
        () => mod.getDiffSummary(...args),
        (summary) => summary.total,
      ),
    getCurrentBranch: (...args) => lightPool(() => mod.getCurrentBranch(...args)),
    listBranches: (...args) => lightPool(() => mod.listBranches(...args)),
    getDefaultBranch: (...args) => lightPool(() => mod.getDefaultBranch(...args)),
    getLog: (...args) => lightPool(() => mod.getLog(...args)),
    // Walks the whole visible history to sort it, like `git log --date-order`.
    getGraphLog: mod.getGraphLog
      ? (...args) => heavyPool(() => mod.getGraphLog!(...args))
      : undefined,
    getCommitBody: (...args) => lightPool(() => mod.getCommitBody(...args)),
    getRemoteUrl: (...args) => lightPool(() => mod.getRemoteUrl(...args)),
    listBranchesDetailed: (...args) => lightPool(() => mod.listBranchesDetailed(...args)),
    getSingleFileDiff: (...args) => heavyPool(() => mod.getSingleFileDiff(...args)),
    getFullContextFileDiff: (...args) => heavyPool(() => mod.getFullContextFileDiff(...args)),
    getCommitFileDiff: (...args) => heavyPool(() => mod.getCommitFileDiff(...args)),
    getCommitFiles: (...args) => heavyPool(() => mod.getCommitFiles(...args)),
    getLocalOnlyHashes: mod.getLocalOnlyHashes
      ? (...args) => lightPool(() => mod.getLocalOnlyHashes!(...args))
      : undefined,
    getUnpulledHashes: mod.getUnpulledHashes
      ? (...args) => lightPool(() => mod.getUnpulledHashes!(...args))
      : undefined,
    getUncommittedStats: mod.getUncommittedStats
      ? (cwd) =>
          scanCheckout(
            'uncommitted_stats',
            cwd,
            () => mod.getUncommittedStats!(cwd),
            (stats) => stats.filesChanged,
          )
      : undefined,
    resetSoft: (...args) => heavyPool(() => mod.resetSoft(...args)),
    listFiles: (...args) => heavyPool(() => mod.listFiles(...args)),
    getStashList: (...args) => lightPool(() => mod.getStashList(...args)),
    getStashShow: (...args) => lightPool(() => mod.getStashShow(...args)),
    getStashFileDiff: (...args) => heavyPool(() => mod.getStashFileDiff(...args)),
    checkIgnore: (...args) => lightPool(() => mod.checkIgnore(...args)),
    listUnmergedFiles: (...args) => lightPool(() => mod.listUnmergedFiles(...args)),
    getRefFingerprint: (...args) => lightPool(() => mod.getRefFingerprint(...args)),
    isAncestor: mod.isAncestor ? (...args) => lightPool(() => mod.isAncestor!(...args)) : undefined,
    // Starts a watch; nothing to throttle.
    monitorRepository: mod.monitorRepository?.bind(mod),
    listWorktrees: (...args) => lightPool(() => mod.listWorktrees(...args)),
    // Writes: callers run them through `nativeGitWrite`, not a read pool.
    addWorktree: mod.addWorktree?.bind(mod),
    removeWorktree: mod.removeWorktree?.bind(mod),
    getBranchSummary: (...args) => heavyPool(() => mod.getBranchSummary(...args)),
    blameFile: (...args) => lightPool(() => mod.blameFile(...args)),
  };
}

/**
 * Get the pooled native git module, or null if it's not available.
 * Result is cached after the first attempt.
 */
export function getNativeGit(): PooledNativeGitModule | null {
  if (process.env.FUNNY_DISABLE_NATIVE_GIT === '1') return null;
  if (loadAttempted) return pooledModule;
  loadAttempted = true;
  try {
    // SAFETY: NativeGitModule is the hand-written subset of the napi exports
    // declared in @funny/native-git's index.d.ts; optional members (e.g.
    // removeWorktree) are bound with `?.` for older builds without them.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    nativeModule = require('@funny/native-git') as NativeGitModule;
    pooledModule = createPooledModule(nativeModule);
    // native git module loaded successfully
  } catch (error) {
    nativeModule = null;
    pooledModule = null;
    // native module not available, CLI fallback will be used
    nativeLoadError = error instanceof Error ? error.message : String(error);
  }
  return pooledModule;
}

export type NativeGitStatus =
  | { state: 'loaded' }
  | { state: 'disabled' }
  | { state: 'unavailable'; error: string };

/**
 * Whether the gitoxide module is in use. Attempts the load if it has not
 * happened yet, so callers can report the outcome at startup instead of the
 * CLI fallback kicking in silently.
 */
export function getNativeGitStatus(): NativeGitStatus {
  if (process.env.FUNNY_DISABLE_NATIVE_GIT === '1') return { state: 'disabled' };
  if (getNativeGit()) return { state: 'loaded' };
  return { state: 'unavailable', error: nativeLoadError ?? 'unknown error' };
}

/**
 * Drop the repositories native git has not used for `maxIdleMs` (its default:
 * 30 s), unmapping their pack files: a large repository's packs are gigabytes
 * of resident pages while its handle stays cached. Returns how many were
 * dropped (0 without the native module).
 */
export function releaseIdleNativeRepositories(maxIdleMs?: number): number {
  getNativeGit();
  return nativeModule?.releaseIdleRepositories?.(maxIdleMs) ?? 0;
}

/** How many repositories native git holds open (0 without the native module). */
/** Repository monitors running in the native module (0 without it). */
export function nativeRepositoryMonitorCount(): number {
  return nativeModule?.monitoredRepositoryCount?.() ?? 0;
}

export function cachedNativeRepositoryCount(): number {
  return nativeModule?.cachedRepositoryCount?.() ?? 0;
}
