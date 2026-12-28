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
 * This fails on a use of `gitApi`, or of one of its methods through the `api`
 * facade, outside `data/git/`, and on a read of the worktree list outside its
 * one query (`data/projects/worktrees.ts`). Importing only its types is fine. The files
 * that still call it are listed in NOT_MOVED_YET: the list only shrinks, so a
 * listed file that no longer calls it fails too. Tests and stories are exempt.
 * Exits non-zero on violation; `--self-test` checks the fixtures.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { checkFixtures, runCheck, stripComments } from './walk-sources';

const ROOT = join(import.meta.dir, '..', '..');
const CLIENT = 'packages/client/src/';
const HOME = `${CLIENT}data/git/`;
const API_FILE = `${CLIENT}lib/api/git.ts`;
const WORKTREES_HOME = `${CLIENT}data/projects/worktrees.ts`;

/** Files that still call the Git API themselves. Remove one when it is moved; never add one. */
const NOT_MOVED_YET = new Set(
  [
    'components/ActivityPane.tsx',
    'components/GitHubProjectGate.tsx',
    'components/PublishRepoDialog.tsx',
    'components/commit-graph/use-branch-actions.ts',
    'components/thread/ChangedFilesSummary.tsx',
    'data/activities/actions.ts',
    'data/projects/remote.ts',
    'hooks/use-commit-actions.ts',
    'hooks/use-commit-workflow.ts',
    'hooks/use-follow-open-checkout.ts',
    'hooks/use-generate-commit-msg.ts',
    'hooks/use-git-remote-actions.ts',
    'hooks/use-publish-state.ts',
    'hooks/use-review-actions.ts',
    'hooks/use-stash-state.ts',
    'lib/api.ts',
  ].map((file) => CLIENT + file),
);

/** The methods of `gitApi`, read from its source so a new one is covered. */
function methodsOf(source: string): string[] {
  const body = source.slice(source.indexOf('export const gitApi = {'));
  return [...stripComments(body).matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name);
}

const METHODS = methodsOf(readFileSync(join(ROOT, API_FILE), 'utf8'));
const CALL = new RegExp(`\\bgitApi\\b|\\bapi\\s*\\??\\.\\s*(?:${METHODS.join('|')})\\b`, 'g');

/** Where the file calls the Git API. */
function calls(source: string, pattern = CALL): { line: number; text: string }[] {
  const code = stripComments(source);
  return [...code.matchAll(pattern)].map((match) => ({
    line: code.slice(0, match.index).split('\n').length,
    text: match[0].replace(/\s+/g, ''),
  }));
}

/** Where the file reads the worktree list. */
const WORKTREE_LIST = /\b(?:worktreesApi|api)\s*\??\.\s*listWorktrees\b/g;

/** Violations for one source file (repo-relative path). */
export function classify(
  file: string,
  source: string,
  notMovedYet: ReadonlySet<string> = NOT_MOVED_YET,
): string[] {
  if (file.startsWith(HOME) || file === API_FILE) return [];
  const listed = file === WORKTREES_HOME ? [] : calls(source, WORKTREE_LIST);
  const lists = listed.map(
    ({ line }) => `${file}:${line}: read the worktrees with useProjectWorktrees (data/projects)`,
  );
  if (lists.length > 0) return lists;
  const found = calls(source);
  if (notMovedYet.has(file)) {
    return found.length > 0
      ? []
      : [`${file}: no longer calls the Git API; remove it from NOT_MOVED_YET`];
  }
  return found.map(
    ({ line, text }) =>
      `${file}:${line}: ${text}: ask Git through data/git (its hooks, read.ts or actions.ts)`,
  );
}

function selfTest(): void {
  if (METHODS.length < 30) throw new Error(`self-test: read only ${METHODS.length} Git methods`);
  const view = `${CLIENT}components/x.tsx`;
  const listed = `${CLIENT}hooks/listed.ts`;
  const check = (file: string, source: string) => classify(file, source, new Set([listed]));
  checkFixtures(
    check,
    [
      [`${HOME}actions.ts`, "import { gitApi } from '@/lib/api/git';"],
      [view, "import type { GraphRefDTO } from '@/lib/api/git';"],
      [view, '// gitApi.getGitStatus was called here'],
      [view, 'await api.createThread(input);'],
      [listed, 'await gitApi.push(id);'],
      [WORKTREES_HOME, 'worktreesApi.listWorktrees(id);'],
      [view, 'await api.removeWorktree(id, path);'],
    ],
    [
      [view, "import { gitApi } from '@/lib/api/git';"],
      [view, 'const log = await api.getGitLog(id);'],
      [view, 'const log = await api\n  .projectGitStatus(id);'],
      [listed, 'await pushBranch(id);'],
      [view, 'await api.listWorktrees(id);'],
    ],
  );
}

const gone = [...NOT_MOVED_YET].filter((file) => !existsSync(join(ROOT, file)));
if (gone.length > 0) {
  console.error(`client git: files of NOT_MOVED_YET that do not exist:\n${gone.join('\n')}`);
  process.exit(1);
}

runCheck({
  root: ROOT,
  roots: [CLIENT],
  exclude: /\.(test|spec|stories)\.tsx?$/,
  classify: (file, source) => classify(file, source),
  selfTest,
  name: 'client git',
  failure: 'Git API used outside data/git',
});
