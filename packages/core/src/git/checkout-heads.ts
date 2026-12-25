/**
 * The `HEAD` of every checkout of a repository (the main one and its linked
 * worktrees), for reads that must answer the same from any of them.
 */

import { readdir, readFile } from 'fs/promises';
import { join } from 'path';

import { gitRead } from './process.js';

/** The commit each checkout is on; one with no commit yet is left out. */
export async function checkoutHeads(cwd: string): Promise<string[]> {
  const result = await gitRead(['worktree', 'list', '--porcelain'], { cwd, reject: false });
  if (result.exitCode !== 0) return [];
  const heads = [...result.stdout.matchAll(/^HEAD ([0-9a-f]+)$/gm)].map((match) => match[1]);
  return [...new Set(heads)].filter((hash) => !/^0+$/.test(hash));
}

/** The checkouts of a repository that rebased, and where each rebase started from. */
export interface RebasedCheckouts {
  /** The repository's common directory: its checkouts share the pairs. */
  repository: string;
  /** Their `HEAD`s, as revisions git reads from any checkout. */
  heads: string[];
  /** The commit a checkout was on when a rebase began, by `rebaseStartKey`. */
  startedFrom: Map<string, string>;
}

/** Identifies a rebase: its checkout's `HEAD`, when it began and the commit it began on. */
export const rebaseStartKey = (head: string, atMs: number, onto: string): string =>
  `${head} ${atMs} ${onto}`;

/** A reflog line where a rebase begins: old hash, new hash, who, when, message. */
const REBASE_START_LINE =
  /^([0-9a-f]+) ([0-9a-f]+) .*> (\d+) [+-]\d{4}\t[^\n]*rebase[^\n]*\(start\):/gim;

/**
 * The checkouts whose `HEAD` reflog records a rebase. The files are read first
 * so git opens only the reflogs that matter among many worktrees, and because
 * they hold the commit each entry moved away from, which git does not print.
 */
export async function rebasedHeads(cwd: string): Promise<RebasedCheckouts> {
  const startedFrom = new Map<string, string>();
  const result = await gitRead(['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd,
    reject: false,
  });
  const repository = result.stdout.trim();
  if (result.exitCode !== 0 || !repository) return { repository: cwd, heads: [], startedFrom };
  const worktrees = await readdir(join(repository, 'worktrees')).catch((): string[] => []);
  const candidates = [
    { head: 'main-worktree/HEAD', dir: repository },
    ...worktrees
      .sort()
      .map((id) => ({ head: `worktrees/${id}/HEAD`, dir: join(repository, 'worktrees', id) })),
  ];
  const reflogs = await Promise.all(
    candidates.map(({ dir }) => readFile(join(dir, 'logs', 'HEAD'), 'utf8').catch(() => '')),
  );
  const heads: string[] = [];
  candidates.forEach(({ head }, index) => {
    if (!reflogs[index].includes('rebase')) return;
    heads.push(head);
    for (const [, from, onto, seconds] of reflogs[index].matchAll(REBASE_START_LINE)) {
      startedFrom.set(rebaseStartKey(head, Number(seconds) * 1000, onto), from);
    }
  });
  return { repository, heads, startedFrom };
}
