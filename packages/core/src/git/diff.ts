/**
 * Diff operations: full diff, diff summary, single-file diff.
 */

import {
  existsSync,
  lstatSync,
  readlinkSync,
  statSync,
  openSync,
  readSync,
  closeSync,
} from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join, dirname, isAbsolute, relative, sep } from 'node:path';

import type {
  FileDiff,
  FileDiffSummary,
  DiffSummaryResponse,
  NestedDirtyStats,
} from '@funny/shared';
import { processError, type DomainError } from '@funny/shared/errors';
import { createStaleWhileRevalidate } from '@funny/shared/stale-while-revalidate';
import { err, errAsync, ok, ResultAsync } from 'neverthrow';

import { getNativeGit } from './native.js';
import { resolveRepoRelativePath } from './path-validation.js';
import { getGitWriteGeneration, gitRead, LARGE_OUTPUT_BYTES } from './process.js';
import { unquoteGitPath } from './quoted-path.js';

// ─── Helpers ────────────────────────────────────────────

/** `--name-status` status letters → the status the review pane shows. */
const STATUS_BY_CODE = new Map<string, FileDiff['status']>([
  ['A', 'added'],
  ['M', 'modified'],
  ['D', 'deleted'],
  ['R', 'renamed'],
  ['C', 'added'],
  ['T', 'modified'],
  ['?', 'added'],
  ['U', 'conflicted'],
]);

/**
 * Parse one `--name-status` line. Callers pass `--no-renames`, matching the
 * native (gitoxide) summary: a rename is a delete plus an add. Should a
 * rename or copy line (`R100\told\tnew`) still arrive, its score is accepted
 * and the destination path is used, instead of dropping the line.
 */
function parseStatusLine(line: string): {
  status: FileDiff['status'];
  path: string;
} | null {
  const match = line.match(/^([MADRCTU?])\d*\t(.+)$/) ?? line.match(/^([MADR?U])\s+(.+)$/);
  if (!match) return null;

  return {
    status: STATUS_BY_CODE.get(match[1]) ?? 'modified',
    path: unquoteGitPath(match[2].split('\t').at(-1)!.trim()),
  };
}

/**
 * Split a unified diff blob into per-file chunks.
 * Each chunk starts with "diff --git a/... b/..."
 */
function splitDiffByFile(rawDiff: string): Map<string, string> {
  const result = new Map<string, string>();
  if (!rawDiff) return result;

  const chunks = rawDiff.split(/(?=^diff --git )/m);
  for (const chunk of chunks) {
    if (!chunk.trim()) continue;
    // Extract path from "diff --git a/foo b/foo"
    const headerMatch = chunk.match(/^diff --git a\/.+ b\/(.+)/);
    if (headerMatch) {
      result.set(headerMatch[1], chunk.trim());
    }
  }
  return result;
}

/** A diff entry's path, and whether it is a whole nested repository. */
interface ClassifiedPath {
  path: string;
  isSubmodule: boolean;
}

/**
 * Normalize a path entry and detect whether it's a submodule / nested git repo.
 * `git ls-files --others --exclude-standard` returns nested repos with a trailing `/`,
 * and `git diff` reports gitlink entries (mode 160000) without content. In both cases
 * the entry represents a whole repo — detect by probing `<cwd>/<path>/.git`.
 */
function classifyPath(cwd: string, rawPath: string): ClassifiedPath {
  const path = rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath;
  // `.git` can be a dir (standalone clone) or a file (submodule gitlink pointer).
  const dotGit = join(cwd, path, '.git');
  return { path, isSubmodule: existsSync(dotGit) };
}

/**
 * Compute a lightweight dirty summary *inside* a nested git repository.
 *
 * Submodules / nested repos appear as a single entry in the parent's diff,
 * so the parent's line counts can't describe what happened inside. This
 * helper inspects the nested repo directly (porcelain + numstat) to surface
 * an aggregate {dirtyFileCount, linesAdded, linesDeleted} for the UI.
 *
 * `pointerMoved` indicates whether the parent's gitlink points at a different
 * commit (i.e. a "modified" submodule in the parent index even when the
 * nested working tree is clean).
 */
async function getNestedDirtyStats(
  submoduleAbsPath: string,
  pointerMoved: boolean,
): Promise<NestedDirtyStats | undefined> {
  if (!existsSync(join(submoduleAbsPath, '.git'))) return undefined;

  // Try gitoxide first — getStatusSummary computes dirty count + line totals
  // in a single in-process call, replacing the `git status` + `git diff` pair.
  // Pass no base branch so it skips upstream rev-list comparisons we don't
  // need here.
  const native = getNativeGit();
  if (native) {
    try {
      const r = await native.getStatusSummary(submoduleAbsPath, null, null);
      if (!pointerMoved && r.dirtyFileCount === 0 && r.linesAdded === 0 && r.linesDeleted === 0) {
        return undefined;
      }
      return {
        dirtyFileCount: r.dirtyFileCount,
        linesAdded: r.linesAdded,
        linesDeleted: r.linesDeleted,
        pointerMoved,
      };
    } catch {
      // Native module failed — fall through to CLI
    }
  }

  try {
    const [statusRes, diffRes] = await Promise.all([
      gitRead(['status', '--porcelain'], { cwd: submoduleAbsPath, reject: false }),
      gitRead(['diff', 'HEAD', '--numstat'], { cwd: submoduleAbsPath, reject: false }),
    ]);
    let dirtyFileCount = 0;
    if (statusRes.exitCode === 0 && statusRes.stdout.trim()) {
      dirtyFileCount = statusRes.stdout.trim().split('\n').filter(Boolean).length;
    }
    let linesAdded = 0;
    let linesDeleted = 0;
    if (diffRes.exitCode === 0 && diffRes.stdout.trim()) {
      for (const line of diffRes.stdout.trim().split('\n')) {
        const parts = line.split('\t');
        if (parts.length >= 2) {
          const a = parseInt(parts[0], 10);
          const d = parseInt(parts[1], 10);
          if (!isNaN(a)) linesAdded += a;
          if (!isNaN(d)) linesDeleted += d;
        }
      }
    }
    if (!pointerMoved && dirtyFileCount === 0 && linesAdded === 0 && linesDeleted === 0) {
      return undefined;
    }
    return { dirtyFileCount, linesAdded, linesDeleted, pointerMoved };
  } catch {
    return undefined;
  }
}

function matchesAnyPattern(filePath: string, patterns: string[]): boolean {
  for (const pattern of patterns) {
    if (pattern.endsWith('/**')) {
      const prefix = pattern.slice(0, -3);
      if (filePath.startsWith(prefix + '/') || filePath === prefix) return true;
    } else if (pattern.startsWith('*')) {
      if (filePath.endsWith(pattern.slice(1))) return true;
    } else if (filePath === pattern) {
      return true;
    }
  }
  return false;
}

// ─── Size limits ───────────────────────────────────────

/** Maximum diff content size per file in bytes (512 KB). Files exceeding this get a truncation notice. */
const MAX_DIFF_BYTES_PER_FILE = 512 * 1024;
/** Maximum total diff payload size in bytes (10 MB). Beyond this, remaining files get empty diffs. */
const MAX_TOTAL_DIFF_BYTES = 10 * 1024 * 1024;
/** Skip line-counting for untracked files larger than this (matches native MAX_UNTRACKED_FILE_SIZE). */
const MAX_UNTRACKED_NUMSTAT_BYTES = 512 * 1024;

/** True when an untracked file should be skipped from `git diff --no-index` (too large or binary). */
function shouldSkipUntrackedDiff(cwd: string, relPath: string): boolean {
  const abs = join(cwd, relPath);
  try {
    const st = statSync(abs);
    if (!st.isFile()) return true;
    if (st.size > MAX_UNTRACKED_NUMSTAT_BYTES) return true;
  } catch {
    return true;
  }
  return isBinaryFile(abs);
}

/**
 * Count additions for a new text file without spawning `git diff --no-index`.
 * Git represents every line in an untracked file as an addition, so reading the
 * bounded file directly produces the same numstat value at a fraction of the
 * cost. Null means the file is missing, oversized, non-regular, or binary.
 */
export async function countUntrackedTextFileLines(
  cwd: string,
  relPath: string,
): Promise<number | null> {
  const abs = join(cwd, relPath);
  try {
    const fileStat = await stat(abs);
    if (!fileStat.isFile() || fileStat.size > MAX_UNTRACKED_NUMSTAT_BYTES) return null;

    const content = await readFile(abs);
    if (content.includes(0)) return null;
    if (content.length === 0) return 0;

    let lines = content[content.length - 1] === 0x0a ? 0 : 1;
    for (const byte of content) {
      if (byte === 0x0a) lines++;
    }
    return lines;
  } catch {
    return null;
  }
}

/** Detect binary files by scanning for a null byte in the first 8 KB. */
function isBinaryFile(path: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(8192);
    const bytesRead = readSync(fd, buf, 0, 8192, 0);
    for (let i = 0; i < bytesRead; i++) {
      if (buf[i] === 0) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function truncateDiff(diff: string): string {
  if (Buffer.byteLength(diff, 'utf8') <= MAX_DIFF_BYTES_PER_FILE) return diff;
  // Truncate to the byte limit, then find the last full line
  const truncated = Buffer.from(diff, 'utf8').subarray(0, MAX_DIFF_BYTES_PER_FILE).toString('utf8');
  const lastNewline = truncated.lastIndexOf('\n');
  return (
    (lastNewline > 0 ? truncated.slice(0, lastNewline) : truncated) +
    '\n\n... [diff truncated — file too large] ...'
  );
}

/**
 * Whether a working-tree file has no tracked baseline and therefore needs a
 * no-index diff against `/dev/null`.
 *
 * Deliberately omit `--exclude-standard`: ignored files are still untracked
 * from Git's perspective and need the same treatment as ordinary untracked
 * files when an agent explicitly reports editing them.
 */
async function shouldUseNoIndexDiff(cwd: string, filePath: string): Promise<boolean> {
  const result = await gitRead(['ls-files', '--others', '--', filePath], {
    cwd,
    reject: false,
  });
  // Outside a Git worktree there is no tracked baseline either.
  return result.exitCode !== 0 || Boolean(result.stdout.trim());
}

type StatusEntry = { status: FileDiff['status']; path: string };

function statusLines(result: { exitCode: number; stdout: string }): string[] {
  return (result.exitCode === 0 ? result.stdout.trim() : '').split('\n').filter(Boolean);
}

/**
 * Staged, unstaged and untracked files of the working tree via the git CLI.
 * `allUnstaged` includes untracked files (as `added`); `stagedPaths` lets
 * callers skip unstaged entries already reported as staged.
 */
async function readWorkingTreeFiles(cwd: string): Promise<{
  stagedFiles: StatusEntry[];
  allUnstaged: StatusEntry[];
  stagedPaths: Set<string>;
}> {
  const [stagedStatusResult, unstagedStatusResult, untrackedResult] = await Promise.all([
    gitRead(['diff', '--staged', '--name-status', '--no-renames'], { cwd, reject: false }),
    gitRead(['diff', '--name-status', '--no-renames'], { cwd, reject: false }),
    gitRead(['ls-files', '--others', '--exclude-standard'], { cwd, reject: false }),
  ]);
  const parse = (result: { exitCode: number; stdout: string }) =>
    statusLines(result)
      .map(parseStatusLine)
      .filter((entry): entry is StatusEntry => entry !== null);
  const stagedFiles = parse(stagedStatusResult);
  const untrackedFiles = statusLines(untrackedResult).map((p) => ({
    status: 'added' as const,
    path: unquoteGitPath(p.trim()),
  }));
  return {
    stagedFiles,
    allUnstaged: [...parse(unstagedStatusResult), ...untrackedFiles],
    stagedPaths: new Set(stagedFiles.map((f) => f.path)),
  };
}

/**
 * Line stats of a file with no git baseline (untracked or ignored): its
 * contents counted as additions, via `git diff --no-index` against `/dev/null`.
 * Returns null on error and for binary files.
 */
async function numstatAgainstEmpty(
  cwd: string,
  relPath: string,
): Promise<{ additions: number; deletions: number } | null> {
  const r = await gitRead(['diff', '--no-index', '--numstat', '--', '/dev/null', relPath], {
    cwd,
    reject: false,
  });
  // --no-index exits 1 when differences exist (expected); bail on 2+ (error).
  if (r.exitCode !== 0 && r.exitCode !== 1) return null;
  const line = r.stdout.trim().split('\n')[0];
  if (!line) return null;
  const parts = line.split('\t');
  if (parts.length < 3) return null;
  const additions = parseInt(parts[0], 10);
  const deletions = parseInt(parts[1], 10);
  if (isNaN(additions) || isNaN(deletions)) return null; // binary files → "-\t-"
  return { additions, deletions };
}

// ─── Public API ─────────────────────────────────────────

/**
 * Get diff information for all changed files.
 * Uses only 4 git commands total (instead of N+3 per file).
 * Applies per-file and total size limits to prevent OOM on large repos.
 */
export function getDiff(cwd: string): ResultAsync<FileDiff[], DomainError> {
  return ResultAsync.fromPromise(
    (async () => {
      // Run all read commands in parallel — no dependency between them
      const [{ stagedFiles, allUnstaged, stagedPaths }, stagedDiffResult, unstagedDiffResult] =
        await Promise.all([
          readWorkingTreeFiles(cwd),
          // Whole working-tree diffs: split and size-limited per file below.
          gitRead(['diff', '--staged', '--no-renames'], {
            cwd,
            reject: false,
            maxOutputBytes: LARGE_OUTPUT_BYTES,
          }),
          gitRead(['diff', '--no-renames'], {
            cwd,
            reject: false,
            maxOutputBytes: LARGE_OUTPUT_BYTES,
          }),
        ]);

      // Parse the full diff blobs into per-file maps
      const stagedDiffMap = splitDiffByFile(
        stagedDiffResult.exitCode === 0 ? stagedDiffResult.stdout : '',
      );
      const unstagedDiffMap = splitDiffByFile(
        unstagedDiffResult.exitCode === 0 ? unstagedDiffResult.stdout : '',
      );

      const diffs: FileDiff[] = [];
      let totalBytes = 0;

      const pushEntry = (
        f: { path: string; status: FileDiff['status'] },
        rawDiff: string,
        staged: boolean,
      ) => {
        const { path, isSubmodule } = classifyPath(cwd, f.path);
        let diff = rawDiff;
        if (isSubmodule) {
          // Gitlinks / nested repos don't have meaningful per-line diffs; keep a marker.
          diff = diff || '';
        } else if (totalBytes < MAX_TOTAL_DIFF_BYTES) {
          diff = truncateDiff(diff);
          totalBytes += Buffer.byteLength(diff, 'utf8');
        } else {
          diff = '... [diff omitted — total payload size limit reached] ...';
        }
        diffs.push({
          path,
          status: f.status,
          diff,
          staged,
          ...(isSubmodule && { kind: 'submodule' as const }),
        });
      };

      for (const f of stagedFiles) {
        pushEntry(f, stagedDiffMap.get(f.path) ?? '', true);
      }

      for (const f of allUnstaged) {
        if (stagedPaths.has(f.path)) continue;
        pushEntry(f, unstagedDiffMap.get(f.path) ?? '', false);
      }

      // Enrich submodules with nested dirty stats (see getDiffSummary).
      const subIdx = diffs.flatMap((d, i) => (d.kind === 'submodule' ? [i] : []));
      if (subIdx.length > 0) {
        await Promise.all(
          subIdx.map(async (i) => {
            const d = diffs[i];
            const nested = await getNestedDirtyStats(
              join(cwd, d.path),
              d.status === 'modified' || d.status === 'added',
            );
            if (nested) diffs[i] = { ...d, nestedDirty: nested };
          }),
        );
      }

      return diffs;
    })(),
    (error) => processError(String(error), 1, ''),
  );
}

/**
 * Get file list without diff content — much faster than getDiff().
 * Only runs name-status and ls-files commands (no full diff).
 * No files are excluded by default — relies on lazy diff loading + virtualization on the client.
 */
export function getDiffSummary(
  cwd: string,
  options?: {
    excludePatterns?: string[];
    maxFiles?: number;
    /**
     * Join an identical scan that is already running instead of starting
     * another one. Only for callers that refetch on change (HTTP routes): a
     * caller that just edited files itself must see a scan started after it.
     */
    shareInFlight?: boolean;
    /**
     * Serve the last summary at once and recompute it in the background,
     * calling this when the recomputed summary differs. Implies sharing an
     * in-flight scan. Same caveat as `shareInFlight`: only for callers that
     * refetch when told the summary changed.
     */
    onChanged?: (summary: DiffSummaryResponse) => void;
  },
): ResultAsync<DiffSummaryResponse, DomainError> {
  const exclude = options?.excludePatterns ?? [];
  const maxFiles = options?.maxFiles ?? 0;
  if (options?.onChanged) {
    const onChanged = options.onChanged;
    return new ResultAsync(
      diffSummaryCache.get(`${cwd}|${exclude.join(',')}|${maxFiles}`, {
        lookup: () =>
          computeDiffSummary(cwd, exclude, maxFiles).then(
            (summary) => ok(summary),
            (error) => err(processError(String(error), 1, '')),
          ),
        onChanged,
        version: getGitWriteGeneration(cwd),
      }),
    );
  }
  if (!options?.shareInFlight) {
    return ResultAsync.fromPromise(computeDiffSummary(cwd, exclude, maxFiles), (error) =>
      processError(String(error), 1, ''),
    );
  }

  const key = `${cwd}|${exclude.join(',')}|${maxFiles}`;
  const generation = getGitWriteGeneration(cwd);
  const existing = diffSummaryInFlight.get(key);
  if (existing && existing.generation === generation) {
    return ResultAsync.fromPromise(existing.promise, (error) => processError(String(error), 1, ''));
  }
  const promise = computeDiffSummary(cwd, exclude, maxFiles);
  diffSummaryInFlight.set(key, { promise, generation });
  const clearInFlight = () => {
    if (diffSummaryInFlight.get(key)?.promise === promise) diffSummaryInFlight.delete(key);
  };
  void promise.then(clearInFlight, clearInFlight);
  return ResultAsync.fromPromise(promise, (error) => processError(String(error), 1, ''));
}

const diffSummaryInFlight = new Map<
  string,
  { promise: Promise<DiffSummaryResponse>; generation: number }
>();

// Stale-while-revalidate for route callers (`onChanged`): a working tree whose
// scan takes seconds serves its last file list at once instead of holding the
// request open. A git write made through this process in the same directory
// bumps its generation and forces a wait for a new scan.
const diffSummaryCache = createStaleWhileRevalidate<DiffSummaryResponse, DomainError>({
  freshMs: 1_000,
  maxStaleMs: 5 * 60_000,
  capacity: 500,
  refreshConcurrency: 2,
});

/** Drop cached diff summaries for a working tree, or all of them. */
export function invalidateDiffSummaryCache(cwd?: string): void {
  if (cwd) diffSummaryCache.invalidateWhere((key) => key.startsWith(cwd + '|'));
  else diffSummaryCache.clear();
}

type BaseFile = {
  path: string;
  status: FileDiffSummary['status'];
  staged: boolean;
  additions: number;
  deletions: number;
};

type BaseFileList = { baseFiles: BaseFile[]; total: number; truncated: boolean };

/**
 * File list with line stats from the native module — additions/deletions come
 * back in the same call, no numstat spawns needed. Null when the native module
 * is unavailable or fails (e.g., empty repo with no HEAD).
 */
async function nativeBaseFiles(
  cwd: string,
  exclude: string[],
  maxFiles: number,
): Promise<BaseFileList | null> {
  const native = getNativeGit();
  if (!native) return null;
  try {
    const r = await native.getDiffSummary(
      cwd,
      exclude.length > 0 ? exclude : null,
      maxFiles > 0 ? maxFiles : null,
    );
    const baseFiles = r.files.map((f) => ({
      path: f.path,
      // SAFETY: the native summary (native-git/src/diff_summary.rs) only
      // emits 'added' | 'modified' | 'deleted' | 'renamed' | 'conflicted',
      // the FileStatus values; napi types the field as a plain string.
      status: f.status as FileDiffSummary['status'],
      staged: f.staged,
      additions: f.additions,
      deletions: f.deletions,
    }));
    return { baseFiles, total: r.total, truncated: r.truncated };
  } catch {
    return null;
  }
}

/** CLI fallback: file list via name-status / ls-files, then line stats via numstat. */
async function cliBaseFiles(
  cwd: string,
  exclude: string[],
  maxFiles: number,
): Promise<BaseFileList> {
  const { stagedFiles, allUnstaged, stagedPaths } = await readWorkingTreeFiles(cwd);

  const included = (f: StatusEntry) => exclude.length === 0 || !matchesAnyPattern(f.path, exclude);
  const toBaseFile = (f: StatusEntry, staged: boolean): BaseFile => ({
    path: f.path,
    status: f.status,
    staged,
    additions: 0,
    deletions: 0,
  });
  const allFiles: BaseFile[] = [
    ...stagedFiles.filter(included).map((f) => toBaseFile(f, true)),
    ...allUnstaged
      .filter((f) => !stagedPaths.has(f.path) && included(f))
      .map((f) => toBaseFile(f, false)),
  ];

  const total = allFiles.length;
  const truncated = maxFiles > 0 && total > maxFiles;
  const listed = truncated ? allFiles.slice(0, maxFiles) : allFiles;
  return { baseFiles: await withLineStats(cwd, listed), total, truncated };
}

async function withLineStats(cwd: string, baseFiles: BaseFile[]): Promise<BaseFile[]> {
  // 2. Enrich with line stats via numstat (CLI fallback only — the
  // native path already returns additions/deletions per file).
  const [stagedNumstat, unstagedNumstat] = await Promise.all([
    gitRead(['diff', '--staged', '--numstat', '--no-renames'], { cwd, reject: false }),
    gitRead(['diff', '--numstat', '--no-renames'], { cwd, reject: false }),
  ]);

  const statMap = new Map<string, { additions: number; deletions: number }>();

  const parseNumstat = (stdout: string, staged: boolean) => {
    if (!stdout) return;
    for (const line of stdout.trim().split('\n')) {
      const parts = line.split('\t');
      if (parts.length >= 3) {
        const additions = parseInt(parts[0], 10);
        const deletions = parseInt(parts[1], 10);
        const path = parts[2].trim();
        if (!isNaN(additions) && !isNaN(deletions)) {
          statMap.set(`${staged ? 's' : 'u'}:${path}`, { additions, deletions });
        }
      }
    }
  };

  if (stagedNumstat.exitCode === 0) parseNumstat(stagedNumstat.stdout, true);
  if (unstagedNumstat.exitCode === 0) parseNumstat(unstagedNumstat.stdout, false);

  // 2b. Untracked files don't appear in `git diff --numstat` because they're not
  // in git's index yet. Compute their line counts via `git diff --no-index` so the
  // UI can show +N for newly added files. Skip nested repos (path ends with "/"),
  // oversized files, and binaries — `git diff --no-index` on a multi-GB binary can
  // hang for tens of seconds and time the request out.
  const untrackedToStat = baseFiles.filter((f) => {
    if (f.staged || f.status !== 'added') return false;
    if (f.path.endsWith('/')) return false;
    if (statMap.has(`u:${f.path}`)) return false;
    return !shouldSkipUntrackedDiff(cwd, f.path);
  });
  if (untrackedToStat.length > 0) {
    await Promise.all(
      untrackedToStat.map(async (f) => {
        const stats = await numstatAgainstEmpty(cwd, f.path);
        if (stats) statMap.set(`u:${f.path}`, stats);
      }),
    );
  }

  // Merge numstat results back into baseFiles before classification.
  return baseFiles.map((f) => {
    const stats = statMap.get(`${f.staged ? 's' : 'u'}:${f.path}`);
    return stats ? { ...f, additions: stats.additions, deletions: stats.deletions } : f;
  });
}

async function computeDiffSummary(
  cwd: string,
  exclude: string[],
  maxFiles: number,
): Promise<DiffSummaryResponse> {
  // 1. Base file list, from the native module or the git CLI.
  const { baseFiles, total, truncated } =
    (await nativeBaseFiles(cwd, exclude, maxFiles)) ?? (await cliBaseFiles(cwd, exclude, maxFiles));

  // 3. Classify submodules/nested repos and emit final summary.
  const files: FileDiffSummary[] = baseFiles.map((f) => {
    const { path, isSubmodule } = classifyPath(cwd, f.path);
    return {
      ...f,
      path,
      ...(isSubmodule && { kind: 'submodule' as const }),
    };
  });

  // 4. Enrich submodule entries with nested dirty stats so the UI can show
  // what changed inside each nested repo as a single aggregate pill.
  const submoduleIndexes = files.flatMap((f, i) => (f.kind === 'submodule' ? [i] : []));
  if (submoduleIndexes.length > 0) {
    await Promise.all(
      submoduleIndexes.map(async (i) => {
        const f = files[i];
        const nested = await getNestedDirtyStats(
          join(cwd, f.path),
          f.status === 'modified' || f.status === 'added',
        );
        if (nested) files[i] = { ...f, nestedDirty: nested };
      }),
    );
  }

  return { files, total, truncated };
}

/**
 * Compute line stats for gitignored files that a session touched.
 *
 * `getDiffSummary` deliberately excludes ignored files — both `git diff` and
 * `ls-files --exclude-standard` skip them — so a session that edits an ignored
 * path (e.g. an `openspec/` doc) gets no +/- in the changed-files summary. Git
 * has no committed baseline for an ignored file, so the only honest signal is
 * its current contents counted as additions, exactly how `getDiffSummary` stats
 * untracked files (`git diff --no-index` against `/dev/null`).
 *
 * Only paths git actually reports as ignored are stat'd, so tracked paths the
 * caller mixes in (e.g. committed/reverted session files that are correctly
 * stat-less) are never miscounted as full-file additions. Binary/oversized
 * files are skipped via the same guard untracked-file stats use.
 *
 * @param relPaths repo-root-relative paths to consider
 * @returns map of repo-relative path → { additions, deletions } for ignored files only
 */
export function getIgnoredFileStats(
  cwd: string,
  relPaths: string[],
): ResultAsync<Map<string, { additions: number; deletions: number }>, DomainError> {
  return ResultAsync.fromPromise(
    (async () => {
      const stats = new Map<string, { additions: number; deletions: number }>();
      if (relPaths.length === 0) return stats;

      // Which of these are ignored? check-ignore echoes back the ignored subset;
      // exit 0 = some ignored, 1 = none, 128 = error.
      const check = await gitRead(['check-ignore', '--', ...relPaths], { cwd, reject: false });
      if (check.exitCode !== 0) return stats;
      const ignored = check.stdout
        .trim()
        .split('\n')
        .map((p) => p.trim())
        .filter(Boolean);
      if (ignored.length === 0) return stats;

      await Promise.all(
        ignored.map(async (relPath) => {
          if (shouldSkipUntrackedDiff(cwd, relPath)) return;
          const fileStats = await numstatAgainstEmpty(cwd, relPath);
          if (fileStats) stats.set(relPath, fileStats);
        }),
      );
      return stats;
    })(),
    (error) => processError(String(error), 1, ''),
  );
}

/** True when `p` is `root` or inside it, whatever the platform's separator. */
function isUnderRoot(p: string, root: string): boolean {
  if (!root) return false;
  const rel = relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Backfill +/- stats for files edited by ABSOLUTE path that live OUTSIDE the
 * thread's cwd — e.g. a sibling git repo the agent touched directly. Such files
 * never appear in the thread repo's working-tree diff, so they reach the
 * changed-files summary stat-less. Here we group them by their enclosing git
 * repo (`rev-parse --show-toplevel`), diff each external repo once, and match
 * the requested absolute paths back to their stats.
 *
 * Files under `excludeRoot` (the thread's own repo/worktree) are skipped — those
 * belong to the in-repo diff, not here.
 *
 * @param absPaths absolute filesystem paths to resolve
 * @param excludeRoot the thread's cwd/worktree; files under it are ignored
 * @returns map of absolute path → { additions, deletions } for resolved files
 */
export function getExternalRepoFileStats(
  absPaths: string[],
  excludeRoot: string,
): ResultAsync<Map<string, { additions: number; deletions: number }>, DomainError> {
  return ResultAsync.fromPromise(
    (async () => {
      const out = new Map<string, { additions: number; deletions: number }>();
      const external = absPaths.filter((p) => isAbsolute(p) && !isUnderRoot(p, excludeRoot));
      if (external.length === 0) return out;

      // Group the requested files by their enclosing git repo toplevel.
      const byRepo = new Map<string, string[]>();
      await Promise.all(
        external.map(async (abs) => {
          const dir = dirname(abs);
          if (!existsSync(dir)) return;
          const r = await gitRead(['rev-parse', '--show-toplevel'], { cwd: dir, reject: false });
          if (r.exitCode !== 0) return;
          const top = r.stdout.trim();
          if (!top) return;
          const list = byRepo.get(top) ?? [];
          list.push(abs);
          byRepo.set(top, list);
        }),
      );

      // Diff each external repo once; match our absolute paths to its rows.
      await Promise.all(
        [...byRepo.entries()].map(async ([top, files]) => {
          const summary = await getDiffSummary(top);
          if (summary.isErr()) return;
          for (const abs of files) {
            const hit = summary.value.files.find(
              (f) => abs === join(top, f.path) || abs.endsWith(`/${f.path}`),
            );
            if (hit && (hit.additions != null || hit.deletions != null)) {
              out.set(abs, { additions: hit.additions ?? 0, deletions: hit.deletions ?? 0 });
            }
          }
        }),
      );
      return out;
    })(),
    (error) => processError(String(error), 1, ''),
  );
}

type FileDiffContext = 'default' | 'full';

function isSymbolicLinkPath(absPath: string): boolean {
  try {
    return lstatSync(absPath).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Format an untracked symlink diff from its link target text without ever
 * following the link or reading the target file.
 */
function formatUntrackedSymlinkDiff(filePath: string, target: string): string {
  const posixPath = filePath.replaceAll('\\', '/');
  return [
    `diff --git a/${posixPath} b/${posixPath}`,
    'new file mode 120000',
    '--- /dev/null',
    `+++ b/${posixPath}`,
    '@@ -0,0 +1 @@',
    `+${target}`,
    '\\ No newline at end of file',
    '',
  ].join('\n');
}

/**
 * Diff a symlink whose parent directories are contained in `cwd`. Never reads
 * the symlink's target file: untracked links are formatted from `readlinkSync`,
 * and tracked/staged links use `git diff` (which compares the mode-120000 blob).
 */
async function symlinkFileDiff(
  cwd: string,
  filePath: string,
  staged: boolean,
  context: FileDiffContext,
): Promise<string> {
  if (!staged && (await shouldUseNoIndexDiff(cwd, filePath))) {
    const target = readlinkSync(join(cwd, filePath));
    return formatUntrackedSymlinkDiff(filePath, target);
  }
  const ctxArgs = context === 'full' ? ['-U99999'] : [];
  const stagedArgs = staged ? ['--staged'] : [];
  const tracked = await gitRead(['diff', ...stagedArgs, ...ctxArgs, '--', filePath], {
    cwd,
    reject: false,
    maxOutputBytes: LARGE_OUTPUT_BYTES,
  });
  return tracked.exitCode === 0 ? tracked.stdout : '';
}

/**
 * Shared implementation of {@link getSingleFileDiff} / {@link getFullContextFileDiff}.
 *
 * Security: `rawFilePath` comes from a request (`?path=`). Absolute paths and
 * `..` segments would let the native reader / `git diff --no-index` read any
 * file on the host, so it is confined to `cwd` before touching disk.
 * Symlinks whose parent directories are inside `cwd` are diffed as their link
 * target text (mode 120000) without ever following the link.
 */
function fileDiffWithContext(
  cwd: string,
  rawFilePath: string,
  staged: boolean,
  context: FileDiffContext,
): ResultAsync<string, DomainError> {
  const safePath = resolveRepoRelativePath(cwd, rawFilePath);
  if (safePath.isErr()) {
    const linkPath = resolveRepoRelativePath(cwd, rawFilePath, { followFinalSymlink: false });
    if (linkPath.isOk() && isSymbolicLinkPath(join(cwd, linkPath.value))) {
      return ResultAsync.fromPromise(
        symlinkFileDiff(cwd, linkPath.value, staged, context),
        (error) => processError(String(error), 1, ''),
      );
    }
    return errAsync(safePath.error);
  }
  const filePath = safePath.value;
  return ResultAsync.fromPromise(
    (async () =>
      (await nativeFileDiff(cwd, filePath, staged, context)) ||
      cliFileDiff(cwd, filePath, staged, context))(),
    (error) => processError(String(error), 1, ''),
  );
}

/**
 * Native (gitoxide) single-file diff. Returns '' when the module is missing,
 * fails, or yields nothing (e.g. an untracked file) so the caller falls back
 * to the CLI.
 */
async function nativeFileDiff(
  cwd: string,
  filePath: string,
  staged: boolean,
  context: FileDiffContext,
): Promise<string> {
  const native = getNativeGit();
  if (!native) return '';
  try {
    return context === 'full'
      ? await native.getFullContextFileDiff(cwd, filePath, staged)
      : await native.getSingleFileDiff(cwd, filePath, staged);
  } catch {
    return '';
  }
}

/** CLI fallback for a single-file diff. `filePath` must already be validated. */
async function cliFileDiff(
  cwd: string,
  filePath: string,
  staged: boolean,
  context: FileDiffContext,
): Promise<string> {
  // -U99999 includes the entire file as context around the changes.
  const ctxArgs = context === 'full' ? ['-U99999'] : [];
  if (!staged && (await shouldUseNoIndexDiff(cwd, filePath))) {
    // Untracked and ignored files, and files outside a Git worktree, need a
    // no-index diff. Guard against large/binary files because
    // `git diff --no-index` on a multi-GB binary can hang for tens of
    // seconds, blocking the request.
    if (shouldSkipUntrackedDiff(cwd, filePath)) return '';
    const noIndex = await gitRead(['diff', '--no-index', ...ctxArgs, '--', '/dev/null', filePath], {
      cwd,
      reject: false,
      maxOutputBytes: LARGE_OUTPUT_BYTES,
    });
    // --no-index exits with 1 when there are differences (expected)
    return noIndex.stdout;
  }
  const stagedArgs = staged ? ['--staged'] : [];
  const tracked = await gitRead(['diff', ...stagedArgs, ...ctxArgs, '--', filePath], {
    cwd,
    reject: false,
    maxOutputBytes: LARGE_OUTPUT_BYTES,
  });
  return tracked.exitCode === 0 ? tracked.stdout : '';
}

/**
 * Get the diff content for a single file.
 */
export function getSingleFileDiff(
  cwd: string,
  filePath: string,
  staged: boolean,
): ResultAsync<string, DomainError> {
  return fileDiffWithContext(cwd, filePath, staged, 'default');
}

/**
 * Get the diff for a single file with full file context (all lines shown).
 */
export function getFullContextFileDiff(
  cwd: string,
  filePath: string,
  staged: boolean,
): ResultAsync<string, DomainError> {
  return fileDiffWithContext(cwd, filePath, staged, 'full');
}
