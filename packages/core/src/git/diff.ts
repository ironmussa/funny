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
import { join, dirname, isAbsolute, relative, sep } from 'node:path';

import type {
  FileDiff,
  FileDiffSummary,
  DiffSummaryResponse,
  NestedDirtyStats,
} from '@funny/shared';
import { processError, type DomainError } from '@funny/shared/errors';
import { errAsync, ResultAsync } from 'neverthrow';

import { getCheckoutScan, tellOnce } from './checkout-state.js';
import { getNativeGit } from './native.js';
import { resolveRepoRelativePath } from './path-validation.js';
import { gitRead, LARGE_OUTPUT_BYTES } from './process.js';
import {
  MAX_UNTRACKED_COUNTED_BYTES,
  readWorkingTreeFiles,
  scanWorkingTree,
  type WorkingTreeScan,
} from './working-tree.js';

// ─── Helpers ────────────────────────────────────────────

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
/** True when an untracked file should be skipped from `git diff --no-index` (too large or binary). */
function shouldSkipUntrackedDiff(cwd: string, relPath: string): boolean {
  const abs = join(cwd, relPath);
  try {
    const st = statSync(abs);
    if (!st.isFile()) return true;
    if (st.size > MAX_UNTRACKED_COUNTED_BYTES) return true;
  } catch {
    return true;
  }
  return isBinaryFile(abs);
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
            const nested = await getNestedDirtyStats(cwd, d.path, d.status);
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
     * Serve the last summary at once and recompute it in the background,
     * calling this once when a recomputed summary differs. Implies sharing an
     * in-flight scan. Same caveat as `shareInFlight`: only for callers that
     * refetch when told the summary changed.
     */
    onChanged?: (summary: DiffSummaryResponse) => void;
  },
): ResultAsync<DiffSummaryResponse, DomainError> {
  const { onChanged } = options ?? {};
  const reader =
    onChanged &&
    tellOnce<DiffSummaryResponse>(
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
      (summary) => onChanged(summary),
    );
  /** Set once there is a scan to answer with: nested repositories take longer. */
  let answered: Promise<DiffSummaryResponse> | undefined;
  const answer = (scan: WorkingTreeScan) => listedFiles(cwd, scan, options);
  const scan = getCheckoutScan(
    cwd,
    reader
      ? {
          onRefreshed: (next) =>
            void Promise.all([answer(next), answered]).then(([summary]) => reader.next(summary)),
        }
      : { fresh: true },
  );
  return scan.andThen((found) => {
    answered = answer(found).then((summary) => reader?.serve(summary) ?? summary);
    return ResultAsync.fromPromise(answered, (error) => processError(String(error), 1, ''));
  });
}

/** The files of a scan a caller asked for, after its exclusions and its limit. */
async function listedFiles(
  cwd: string,
  scan: WorkingTreeScan,
  { excludePatterns = [], maxFiles = 0 }: { excludePatterns?: string[]; maxFiles?: number } = {},
): Promise<DiffSummaryResponse> {
  const all = await describedFiles(cwd, scan);
  const files =
    excludePatterns.length > 0
      ? all.filter((file) => !matchesAnyPattern(file.path, excludePatterns))
      : all;
  const truncated = maxFiles > 0 && files.length > maxFiles;
  return { files: truncated ? files.slice(0, maxFiles) : files, total: files.length, truncated };
}

/** The described files of each scan: asked by every view of the same scan. */
const described = new WeakMap<WorkingTreeScan, Promise<FileDiffSummary[]>>();

/** A scan's files, with the nested repositories among them and what changed inside each. */
function describedFiles(cwd: string, scan: WorkingTreeScan): Promise<FileDiffSummary[]> {
  const known = described.get(scan);
  if (known) return known;
  const files = Promise.all(
    scan.files.map(async (file): Promise<FileDiffSummary> => {
      const { path, isSubmodule } = classifyPath(cwd, file.path);
      if (!isSubmodule) return { ...file, path };
      const nestedDirty = await getNestedDirtyStats(cwd, path, file.status);
      return { ...file, path, kind: 'submodule', ...(nestedDirty && { nestedDirty }) };
    }),
  );
  described.set(scan, files);
  return files;
}

/**
 * What changed inside a nested repository. The parent lists it as one entry, so
 * its own line counts cannot tell. `pointerMoved`: the parent's gitlink may
 * point at another commit, even with a clean tree inside.
 */
async function getNestedDirtyStats(
  cwd: string,
  path: string,
  status: FileDiff['status'],
): Promise<NestedDirtyStats | undefined> {
  const pointerMoved = status === 'modified' || status === 'added';
  const scan = await scanWorkingTree(join(cwd, path)).catch(() => null);
  if (!scan) return undefined;
  const { linesAdded, linesDeleted } = scan;
  const dirtyFileCount = scan.files.length;
  if (!pointerMoved && dirtyFileCount === 0) return undefined;
  return { dirtyFileCount, linesAdded, linesDeleted, pointerMoved };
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
