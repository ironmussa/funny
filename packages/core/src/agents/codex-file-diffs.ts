/**
 * The patch of a file Codex changed, captured while it still exists: Codex
 * reports a change only after applying it, and a later edit or commit can
 * leave Git with nothing to diff. Moved out of `codex-process.ts` unchanged.
 */
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, dirname, isAbsolute, join, resolve } from 'path';

import { getFullContextFileDiff, gitRead, LARGE_OUTPUT_BYTES } from '../git/index.js';

const MAX_CACHED_CREATED_FILE_DIFFS = 64;
const MAX_CACHED_CREATED_FILE_DIFF_BYTES = 512 * 1024;
const MAX_TRACKED_FILE_SNAPSHOTS = 64;
const MAX_TRACKED_FILE_SNAPSHOT_BYTES = 512 * 1024;
const MAX_TOTAL_FILE_SNAPSHOT_BYTES = 4 * 1024 * 1024;

function isFileCreation(kind: string): boolean {
  return kind === 'add' || kind === 'create';
}

function isFileDeletion(kind: string): boolean {
  return kind === 'delete' || kind === 'remove';
}

/**
 * Reverse a creation patch into a deletion patch. This is used only when the
 * SDK announces that a temporary file was deleted after it has disappeared
 * from disk, so Git cannot produce the historical patch anymore.
 */
function makeDeletionDiff(filePath: string, creationDiff: string): string {
  let inHunk = false;

  return creationDiff
    .split('\n')
    .map((line) => {
      if (line.startsWith('diff --git ')) return `diff --git a/${filePath} b/${filePath}`;
      if (line.startsWith('new file mode '))
        return line.replace('new file mode ', 'deleted file mode ');
      if (line.startsWith('--- ')) return `--- a/${filePath}`;
      if (line.startsWith('+++ ')) return '+++ /dev/null';

      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
      if (hunk) {
        inHunk = true;
        const [, oldStart, oldCount, newStart, newCount, suffix] = hunk;
        const oldRange = newCount ? `${newStart},${newCount}` : newStart;
        const newRange = oldCount ? `${oldStart},${oldCount}` : oldStart;
        return `@@ -${oldRange} +${newRange} @@${suffix}`;
      }

      if (!inHunk) return line;
      if (line.startsWith('+')) return `-${line.slice(1)}`;
      if (line.startsWith('-')) return `+${line.slice(1)}`;
      return line;
    })
    .join('\n');
}

/** Read a file for snapshotting, skipping anything too large to diff cheaply. */
async function readSmallFile(absolutePath: string): Promise<Buffer | null> {
  try {
    const content = await readFile(absolutePath);
    return content.byteLength > MAX_TRACKED_FILE_SNAPSHOT_BYTES ? null : content;
  } catch {
    return null;
  }
}

function buffersEqual(a: Buffer | null, b: Buffer | null): boolean {
  if (!a || !b) return a === b;
  return a.equals(b);
}

/** Git produces no useful text patch for binary payloads. */
function isBinaryContent(content: Buffer | null): boolean {
  return content ? content.includes(0) : false;
}

/**
 * Run a `-z` git command and return the paths it reports. Failures (not a
 * repository, no HEAD yet) degrade to an empty list — snapshotting is a
 * best-effort optimization, never a hard requirement for the turn.
 */
async function listGitPaths(cwd: string, args: string[]): Promise<string[]> {
  const result = await gitRead(args, { cwd, reject: false });
  if (result.exitCode !== 0) return [];
  return result.stdout.split('\0').filter(Boolean);
}

/**
 * Diff the pre-turn snapshot of a file against its current content. Git can
 * only diff what is on disk, so both sides are materialized into a temporary
 * directory and the resulting patch is re-headed with the real path.
 */
async function createHistoricalFileDiff(
  filePath: string,
  previousContent: Buffer,
  currentContent: Buffer | null,
  kind: string,
): Promise<string | undefined> {
  if (isBinaryContent(previousContent) || isBinaryContent(currentContent)) return undefined;

  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), 'funny-codex-diff-'));
    const oldPath = join(dir, 'before');
    const newPath = join(dir, 'after');
    await writeFile(oldPath, previousContent);
    await writeFile(newPath, currentContent ?? Buffer.alloc(0));
    // --no-index exits with 1 when the files differ, which is the expected case.
    const result = await gitRead(['diff', '--no-index', '-U99999', '--', oldPath, newPath], {
      cwd: dir,
      reject: false,
      maxOutputBytes: LARGE_OUTPUT_BYTES,
    });
    if (!result.stdout.trim()) return undefined;
    return rewriteDiffPaths(result.stdout, filePath, !currentContent || isFileDeletion(kind));
  } catch {
    return undefined;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Replace the temp-file paths in a `--no-index` patch with the real path. */
function rewriteDiffPaths(diff: string, filePath: string, deleted: boolean): string {
  let inHunk = false;

  return diff
    .split('\n')
    .map((line) => {
      if (inHunk) return line;
      if (line.startsWith('@@ ')) {
        inHunk = true;
        return line;
      }
      if (line.startsWith('diff --git ')) return `diff --git a/${filePath} b/${filePath}`;
      if (line.startsWith('--- ')) return `--- a/${filePath}`;
      if (line.startsWith('+++ ')) return deleted ? '+++ /dev/null' : `+++ b/${filePath}`;
      return line;
    })
    .join('\n');
}

/**
 * The file changes of one Codex thread: the content of every dirty file
 * before a turn, so a change's patch can be built after Codex applied it,
 * and the patches of files Codex created, so their later deletion still
 * shows what was removed.
 */
export class CodexFileChangeTracker {
  constructor(private readonly cwd: string) {}

  /**
   * Codex reports deletions after the file has already disappeared. Retain
   * small creation patches so a later delete can still render its removed
   * content instead of an empty Edit card.
   */
  private createdFileDiffsByPath = new Map<string, string>();
  /** Content immediately before the next file-change event for a path. */
  private fileSnapshotsByPath = new Map<string, Buffer>();

  /**
   * Enrich a file change with the working-tree patch while that patch still
   * exists, falling back to the diff Codex reported. Codex can change into a
   * sibling worktree during a turn, so absolute paths are resolved from their
   * own directory rather than the thread's original working directory.
   */
  async capture(
    changes: Array<{ path: string; kind: string; diff?: string }>,
  ): Promise<Record<string, { type: string; unified_diff?: string }>> {
    const captured = await Promise.all(
      changes.map(async (change) => {
        const snapshotPath = this.snapshotPath(change.path);
        const previousContent = this.fileSnapshotsByPath.get(snapshotPath);
        const currentContent = await readSmallFile(snapshotPath);
        const absolutePath = isAbsolute(change.path);
        const cwd = absolutePath ? dirname(change.path) : this.cwd;
        const filePath = absolutePath ? basename(change.path) : change.path;
        let unifiedDiff =
          previousContent && !buffersEqual(previousContent, currentContent)
            ? await createHistoricalFileDiff(
                change.path,
                previousContent,
                currentContent,
                change.kind,
              )
            : undefined;
        if (!unifiedDiff) {
          const result = await getFullContextFileDiff(cwd, filePath, false);
          unifiedDiff = result.isOk() && result.value.trim() ? result.value : undefined;
        }
        if (!unifiedDiff && isFileDeletion(change.kind)) {
          const createdDiff = this.createdFileDiffsByPath.get(change.path);
          if (createdDiff) unifiedDiff = makeDeletionDiff(change.path, createdDiff);
          this.createdFileDiffsByPath.delete(change.path);
        }
        if (!unifiedDiff && change.diff?.trim()) unifiedDiff = change.diff;
        if (unifiedDiff && isFileCreation(change.kind)) {
          this.rememberCreatedFileDiff(change.path, unifiedDiff);
        }
        if (currentContent) this.fileSnapshotsByPath.set(snapshotPath, currentContent);
        else this.fileSnapshotsByPath.delete(snapshotPath);
        return [
          change.path,
          { type: change.kind, unified_diff: unifiedDiff ?? undefined },
        ] as const;
      }),
    );
    return Object.fromEntries(captured);
  }

  private snapshotPath(filePath: string): string {
    return isAbsolute(filePath) ? filePath : resolve(this.cwd, filePath);
  }

  /**
   * Snapshot files that are already dirty before Codex starts the turn. Codex
   * reports file changes only after applying them, so this is the only
   * reliable way to preserve a later edit that restores a file to HEAD.
   */
  async snapshotChangedFiles(): Promise<void> {
    this.fileSnapshotsByPath.clear();
    const [tracked, untracked] = await Promise.all([
      listGitPaths(this.cwd, ['diff', '--name-only', '-z', 'HEAD', '--']),
      listGitPaths(this.cwd, ['ls-files', '--others', '--exclude-standard', '-z', '--']),
    ]);
    const paths = [...new Set([...tracked, ...untracked])].slice(0, MAX_TRACKED_FILE_SNAPSHOTS);
    let totalBytes = 0;
    for (const filePath of paths) {
      const absolutePath = resolve(this.cwd, filePath);
      const content = await readSmallFile(absolutePath);
      if (!content || totalBytes + content.byteLength > MAX_TOTAL_FILE_SNAPSHOT_BYTES) continue;
      this.fileSnapshotsByPath.set(absolutePath, content);
      totalBytes += content.byteLength;
    }
  }

  private rememberCreatedFileDiff(filePath: string, unifiedDiff: string): void {
    if (Buffer.byteLength(unifiedDiff, 'utf8') > MAX_CACHED_CREATED_FILE_DIFF_BYTES) return;
    this.createdFileDiffsByPath.delete(filePath);
    this.createdFileDiffsByPath.set(filePath, unifiedDiff);
    if (this.createdFileDiffsByPath.size > MAX_CACHED_CREATED_FILE_DIFFS) {
      const oldestPath = this.createdFileDiffsByPath.keys().next().value;
      if (oldestPath) this.createdFileDiffsByPath.delete(oldestPath);
    }
  }
}
