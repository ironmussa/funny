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

/**
 * The checkouts whose `HEAD` reflog records a rebase, as revisions git reads
 * from any checkout, and the repository's common directory. The files are read
 * first so git opens only the reflogs that matter among many worktrees.
 */
export async function rebasedHeads(cwd: string): Promise<{ repository: string; heads: string[] }> {
  const result = await gitRead(['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd,
    reject: false,
  });
  const repository = result.stdout.trim();
  if (result.exitCode !== 0 || !repository) return { repository: cwd, heads: [] };
  const worktrees = await readdir(join(repository, 'worktrees')).catch((): string[] => []);
  const candidates = [
    { head: 'main-worktree/HEAD', dir: repository },
    ...worktrees
      .sort()
      .map((id) => ({ head: `worktrees/${id}/HEAD`, dir: join(repository, 'worktrees', id) })),
  ];
  const rebased = await Promise.all(
    candidates.map(async ({ dir }) =>
      (await readFile(join(dir, 'logs', 'HEAD'), 'utf8').catch(() => '')).includes('rebase'),
    ),
  );
  return {
    repository,
    heads: candidates.flatMap(({ head }, index) => (rebased[index] ? [head] : [])),
  };
}
