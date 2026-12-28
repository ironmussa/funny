/**
 * One scan of a working tree: every changed file with its line counts, and the
 * lines of the whole tree against HEAD. Everything funny says about what is
 * not committed in a folder comes from here (openspec
 * `git-repository-per-checkout`, D6); `checkout-state.ts` shares the scans, and
 * is what callers want.
 */

import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { FileDiff } from '@funny/shared';
import { createConcurrencyLimiter } from '@funny/shared/async';

import { createCheckoutScanner } from './checkout-scan.js';
import { getNativeGit, withHeavySlot } from './native.js';
import { gitRead } from './process.js';
import { unquoteGitPath } from './quoted-path.js';

/** A changed file, listed once: staged when any of it is. */
export interface ChangedFile {
  path: string;
  status: FileDiff['status'];
  staged: boolean;
  additions: number;
  deletions: number;
}

export interface WorkingTreeScan {
  files: ChangedFile[];
  /**
   * Lines of every changed file against HEAD. Not always the sum of `files`: a
   * file with staged and unstaged changes has only its staged lines there.
   */
  linesAdded: number;
  linesDeleted: number;
}

/** Untracked files larger than this count no lines (the native module does the same). */
export const MAX_UNTRACKED_COUNTED_BYTES = 512 * 1024;
const UNTRACKED_LINE_COUNT_CONCURRENCY = 4;

/**
 * One scan at a time per checkout, each in a slot of the heavy pool. A scan
 * stats every file, so several of one checkout only compete for the same disk.
 * A waiting scan holds no slot.
 */
const scanCheckout = createCheckoutScanner(withHeavySlot);

/** Scan the working tree at `cwd` now, past every cache. */
export function scanWorkingTree(cwd: string): Promise<WorkingTreeScan> {
  return scanCheckout(
    cwd,
    async () => (await nativeScan(cwd)) ?? cliScan(cwd),
    (scan) => scan.files.length,
  );
}

const sumLines = (files: readonly ChangedFile[]) => ({
  linesAdded: files.reduce((sum, file) => sum + file.additions, 0),
  linesDeleted: files.reduce((sum, file) => sum + file.deletions, 0),
});

/** Null when the native module is missing or fails (a repository with no HEAD). */
async function nativeScan(cwd: string): Promise<WorkingTreeScan | null> {
  const native = getNativeGit();
  if (!native) return null;
  try {
    const { files: found, linesAdded, linesDeleted } = await native.getDiffSummary(cwd);
    const files = found.map((file) => ({
      path: file.path,
      // SAFETY: the native summary (native-git/src/diff_summary.rs) only
      // emits 'added' | 'modified' | 'deleted' | 'renamed' | 'conflicted',
      // the FileStatus values; napi types the field as a plain string.
      status: file.status as ChangedFile['status'],
      staged: file.staged,
      additions: file.additions,
      deletions: file.deletions,
    }));
    // A binary built before it counted the totals: the listed lines.
    if (linesAdded === undefined || linesDeleted === undefined)
      return { files, ...sumLines(files) };
    return { files, linesAdded, linesDeleted };
  } catch {
    return null;
  }
}

/** The same scan with the git CLI. */
async function cliScan(cwd: string): Promise<WorkingTreeScan> {
  const numstat = (...args: string[]) =>
    gitRead(['diff', ...args, '--numstat', '--no-renames'], { cwd, reject: false }).then(
      parseNumstat,
    );
  const [{ stagedFiles, allUnstaged, untracked, stagedPaths }, staged, unstaged, fromHead] =
    await Promise.all([readWorkingTreeFiles(cwd), numstat('--staged'), numstat(), numstat('HEAD')]);

  // Untracked files are in no diff. Their lines are read with bounded
  // concurrency: one `git diff --no-index` per file can saturate a machine when
  // a generated folder is left unignored.
  const limit = createConcurrencyLimiter(UNTRACKED_LINE_COUNT_CONCURRENCY);
  const newLines = new Map<string, number>();
  await Promise.all(
    untracked.map((path) =>
      limit(async () => {
        if (path.endsWith('/')) return;
        const lines = await countUntrackedTextFileLines(cwd, path);
        if (lines !== null) newLines.set(path, lines);
      }),
    ),
  );

  const files = [
    ...stagedFiles.map((file) => ({ ...file, staged: true, ...linesOf(staged, file.path) })),
    ...allUnstaged
      .filter((file) => !stagedPaths.has(file.path))
      .map((file) => ({
        ...file,
        staged: false,
        ...(unstaged.get(file.path) ?? { additions: newLines.get(file.path) ?? 0, deletions: 0 }),
      })),
  ];
  // Nothing to compare with before the first commit: every listed line is new.
  if (fromHead.size === 0) return { files, ...sumLines(files) };
  let linesAdded = 0;
  let linesDeleted = 0;
  for (const { additions, deletions } of fromHead.values()) {
    linesAdded += additions;
    linesDeleted += deletions;
  }
  for (const lines of newLines.values()) linesAdded += lines;
  return { files, linesAdded, linesDeleted };
}

interface FileLines {
  additions: number;
  deletions: number;
}

const linesOf = (stats: Map<string, FileLines>, path: string): FileLines =>
  stats.get(path) ?? { additions: 0, deletions: 0 };

/** `git diff --numstat` by path; a binary file ("-") has no entry. */
function parseNumstat(result: { exitCode: number; stdout: string }): Map<string, FileLines> {
  const stats = new Map<string, FileLines>();
  for (const line of statusLines(result)) {
    const [added = '', deleted = '', path] = line.split('\t');
    const additions = parseInt(added, 10);
    const deletions = parseInt(deleted, 10);
    if (!path || isNaN(additions) || isNaN(deletions)) continue;
    stats.set(unquoteGitPath(path.trim()), { additions, deletions });
  }
  return stats;
}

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

type StatusEntry = { status: FileDiff['status']; path: string };

function statusLines(result: { exitCode: number; stdout: string }): string[] {
  return (result.exitCode === 0 ? result.stdout.trim() : '').split('\n').filter(Boolean);
}

/**
 * Staged, unstaged and untracked files of the working tree via the git CLI.
 * `allUnstaged` includes untracked files (as `added`); `stagedPaths` lets
 * callers skip unstaged entries already reported as staged.
 */
export async function readWorkingTreeFiles(cwd: string): Promise<{
  stagedFiles: StatusEntry[];
  allUnstaged: StatusEntry[];
  untracked: string[];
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
    untracked: untrackedFiles.map((f) => f.path),
    stagedPaths: new Set(stagedFiles.map((f) => f.path)),
  };
}

/**
 * Count additions for a new text file without spawning `git diff --no-index`.
 * Git represents every line in an untracked file as an addition, so reading the
 * bounded file directly produces the same numstat value at a fraction of the
 * cost. Null means the file is missing, oversized, non-regular, or binary.
 */
async function countUntrackedTextFileLines(cwd: string, relPath: string): Promise<number | null> {
  const abs = join(cwd, relPath);
  try {
    const fileStat = await stat(abs);
    if (!fileStat.isFile() || fileStat.size > MAX_UNTRACKED_COUNTED_BYTES) return null;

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
