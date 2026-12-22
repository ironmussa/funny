/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * Carry a local thread's uncommitted edits into the worktree it moves to
 * (`funny_move_to_worktree`). Without it the edits the agent made before
 * moving stay in the project checkout, and the worktree starts without them.
 *
 * Only the files the thread's own edit tools wrote are carried, never the rest
 * of the checkout: other threads and the user work there too. A file is
 * carried only when its changes are unstaged (or it is untracked) and the
 * worktree takes them cleanly; anything else stays where it is and is
 * reported. The checkout copies are discarded only after the worktree has
 * them, through the caller's `discard` (an undoable `git.destructive`).
 */

import { mkdir, copyFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { gitRead, gitWrite, LARGE_OUTPUT_BYTES, resolveInCheckout } from '@funny/core/git';
import { toolCallFilePath } from '@funny/shared';
import { errorMessage } from '@funny/shared/errors';

export interface CarryToolCall {
  name: string;
  input?: string | null;
}

export interface CarryMessage {
  toolCalls?: CarryToolCall[] | null;
}

/** `file` relative to `root` with `/` separators, or null when it is outside it. */
function insideRoot(root: string, file: string): string | null {
  const rel = path.relative(path.resolve(root), path.resolve(root, file));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/** The checkout-relative paths the thread's edit tools wrote, sorted. */
export function threadEditedPaths(messages: CarryMessage[], projectPath: string): string[] {
  const paths = new Set<string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      const file = toolCallFilePath(call);
      const rel = file ? insideRoot(projectPath, file) : null;
      if (rel) paths.add(rel);
    }
  }
  return [...paths].sort();
}

export interface LeftFile {
  path: string;
  reason: string;
}

export interface CarryOutcome {
  /** Moved to the worktree and discarded from the checkout. */
  carried: string[];
  /** Still changed in the checkout, with why. */
  left: LeftFile[];
}

interface DirtyFile {
  path: string;
  untracked: boolean;
  staged: boolean;
}

/** `git status --porcelain -z` entries for `paths`. */
async function dirtyFiles(cwd: string, paths: string[]): Promise<DirtyFile[]> {
  const status = await gitRead(
    ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', ...paths],
    { cwd, reject: false },
  );
  if (status.exitCode !== 0) return [];
  const entries = status.stdout.split('\0');
  const files: DirtyFile[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    // A rename or copy is followed by its source path.
    if (xy[0] === 'R' || xy[0] === 'C') i++;
    files.push({
      path: entry.slice(3),
      untracked: xy === '??',
      staged: xy !== '??' && xy[0] !== ' ',
    });
  }
  return files;
}

async function applyPatch(projectPath: string, worktreePath: string, paths: string[]) {
  const diff = await gitRead(['diff', '--binary', '--', ...paths], {
    cwd: projectPath,
    reject: false,
    // A binary patch can be far larger than the default output cap.
    maxOutputBytes: LARGE_OUTPUT_BYTES,
  });
  if (diff.exitCode !== 0) return `git diff failed: ${diff.stderr.trim()}`;
  if (!diff.stdout.trim()) return null;
  const patchFile = path.join(tmpdir(), `funny-carry-${crypto.randomUUID()}.patch`);
  await writeFile(patchFile, diff.stdout.endsWith('\n') ? diff.stdout : `${diff.stdout}\n`);
  try {
    // Without --3way: it applies every file or none.
    const applied = await gitWrite(['apply', '--whitespace=nowarn', patchFile], {
      cwd: worktreePath,
      reject: false,
    });
    return applied.exitCode === 0 ? null : applied.stderr.trim() || 'git apply failed';
  } finally {
    await rm(patchFile, { force: true });
  }
}

async function copyUntracked(projectPath: string, worktreePath: string, file: string) {
  const target = path.join(worktreePath, file);
  if (await Bun.file(target).exists()) return 'the worktree already has this file';
  const inCheckout = resolveInCheckout(worktreePath, file);
  if (inCheckout.isErr()) return inCheckout.error.message;
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile(path.join(projectPath, file), target);
  return null;
}

async function sortDirtyFiles(projectPath: string, paths: string[]) {
  const left: LeftFile[] = [];
  const tracked: string[] = [];
  const untracked: string[] = [];
  for (const file of await dirtyFiles(projectPath, paths)) {
    if (file.staged) left.push({ path: file.path, reason: 'it has staged changes' });
    else if (file.untracked) untracked.push(file.path);
    else tracked.push(file.path);
  }
  return { left, tracked, untracked };
}

/** Apply the tracked edits as one patch: every file is carried, or none. */
async function carryTracked(
  projectPath: string,
  worktreePath: string,
  tracked: string[],
  copied: string[],
  left: LeftFile[],
) {
  if (tracked.length === 0) return;
  const failure = await applyPatch(projectPath, worktreePath, tracked);
  if (!failure) {
    copied.push(...tracked);
    return;
  }
  for (const file of tracked) {
    left.push({ path: file, reason: `the worktree did not take the patch (${failure})` });
  }
}

async function carryUntracked(
  projectPath: string,
  worktreePath: string,
  untracked: string[],
  copied: string[],
  left: LeftFile[],
) {
  for (const file of untracked) {
    const failure = await copyUntracked(projectPath, worktreePath, file).catch(errorMessage);
    if (failure) left.push({ path: file, reason: failure });
    else copied.push(file);
  }
}

/**
 * Move the changes of `paths` from `projectPath` to `worktreePath`, then ask
 * `discard` to drop them from the checkout. Never throws for a file it cannot
 * carry: that file is left, with its reason.
 */
export async function carryThreadChanges(params: {
  projectPath: string;
  worktreePath: string;
  paths: string[];
  discard: (paths: string[]) => Promise<string | null>;
}): Promise<CarryOutcome> {
  const { projectPath, worktreePath } = params;
  if (params.paths.length === 0) return { carried: [], left: [] };

  const { left, tracked, untracked } = await sortDirtyFiles(projectPath, params.paths);
  const copied: string[] = [];
  await carryTracked(projectPath, worktreePath, tracked, copied, left);
  await carryUntracked(projectPath, worktreePath, untracked, copied, left);

  if (copied.length === 0) return { carried: [], left };
  const discardFailure = await params.discard(copied);
  if (!discardFailure) return { carried: copied, left };
  for (const file of copied) {
    left.push({
      path: file,
      reason: `copied to the worktree but still changed in the checkout (${discardFailure})`,
    });
  }
  return { carried: [], left };
}
