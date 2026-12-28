#!/usr/bin/env bun
/**
 * Fitness function: the client asks Git through one place, `data/git/`
 * (CLAUDE.md → "Data layer"; openspec `git-repository-per-checkout`, D8).
 *
 * What is uncommitted in a folder and how its branch compares with its base are
 * kept once, and one planner decides which request answers a question. A view
 * that calls the Git API itself asks for the same thing again and keeps a copy
 * nobody updates: that is how the History graph and the prompt showed different
 * line counts for one folder.
 *
 * This fails on a use of `gitApi` outside `data/git/` (the `api` facade does not
 * have it), and on a read of the worktree list outside its one query
 * (`data/projects/worktrees.ts`). Importing only its types is fine. Tests and
 * stories are exempt.
 * Exits non-zero on violation; `--self-test` checks the fixtures.
 */

import { join } from 'node:path';

import { checkFixtures, runCheck, stripComments } from './walk-sources';

const ROOT = join(import.meta.dir, '..', '..');
const CLIENT = 'packages/client/src/';
const HOME = `${CLIENT}data/git/`;
const API_FILE = `${CLIENT}lib/api/git.ts`;
const WORKTREES_HOME = `${CLIENT}data/projects/worktrees.ts`;

/** Where the file has the Git API. */
const CALL = /\bgitApi\b/g;

/** The lines where the file's code matches. */
function linesOf(source: string, pattern: RegExp): number[] {
  const code = stripComments(source);
  return [...code.matchAll(pattern)].map((match) => code.slice(0, match.index).split('\n').length);
}

/** Where the file reads the worktree list. */
const WORKTREE_LIST = /\b(?:worktreesApi|api)\s*\??\.\s*listWorktrees\b/g;

/** Violations for one source file (repo-relative path). */
export function classify(file: string, source: string): string[] {
  if (file.startsWith(HOME) || file === API_FILE) return [];
  const lists = file === WORKTREES_HOME ? [] : linesOf(source, WORKTREE_LIST);
  return [
    ...lists.map(
      (line) => `${file}:${line}: read the worktrees with useProjectWorktrees (data/projects)`,
    ),
    ...linesOf(source, CALL).map(
      (line) =>
        `${file}:${line}: gitApi: ask Git through data/git (its hooks, read.ts, actions.ts or commands.ts)`,
    ),
  ];
}

function selfTest(): void {
  const view = `${CLIENT}components/x.tsx`;
  checkFixtures(
    classify,
    [
      [`${HOME}actions.ts`, "import { gitApi } from '@/lib/api/git';"],
      [view, "import type { GraphRefDTO } from '@/lib/api/git';"],
      [view, '// gitApi.getGitStatus was called here'],
      [view, 'await api.createThread(input);'],
      [WORKTREES_HOME, 'worktreesApi.listWorktrees(id);'],
      [view, 'await api.removeWorktree(id, path);'],
    ],
    [
      [view, "import { gitApi } from '@/lib/api/git';"],
      [`${CLIENT}lib/api.ts`, 'export const api = { ...gitApi };'],
      [WORKTREES_HOME, 'await gitApi.push(id);'],
      [view, 'await api.listWorktrees(id);'],
    ],
  );
}

runCheck({
  root: ROOT,
  roots: [CLIENT],
  exclude: /\.(test|spec|stories)\.tsx?$/,
  classify,
  selfTest,
  name: 'client git',
  failure: 'Git API used outside data/git',
});
