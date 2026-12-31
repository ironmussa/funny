#!/usr/bin/env bun
/**
 * Fitness function: Git is asked through one place on each side (openspec
 * `git-repository-per-checkout`, D8): `data/git/` in the client
 * (packages/client/CLAUDE.md → "Git state"), the checkout scan in the runner.
 *
 * What is uncommitted in a folder and how its branch compares with its base are
 * kept once, and one planner decides which request answers a question. A view
 * that calls the Git API itself asks for the same thing again and keeps a copy
 * nobody updates: that is how the History graph and the prompt showed different
 * line counts for one folder.
 *
 * This fails on a use of `gitApi` outside `data/git/` (the `api` facade does not
 * have it), and on a read of the worktree list outside its one query
 * (`data/projects/worktrees.ts`). Importing only its types is fine.
 *
 * In `core` and `runtime` it fails on a scan of a folder's changes that goes
 * around `core/src/git/checkout-state.ts`: `scanWorkingTree`, or the native
 * module's `getDiffSummary`. Such a scan is one more pass over the folder, and
 * its answer can differ from the one the other views got.
 *
 * Tests and stories are exempt.
 * Exits non-zero on violation; `--self-test` checks the fixtures.
 */

import { join } from 'node:path';

import { checkFixtures, runCheck, stripComments } from './walk-sources';

const ROOT = join(import.meta.dir, '..', '..');
const CLIENT = 'packages/client/src/';
const HOME = `${CLIENT}data/git/`;
const API_FILE = `${CLIENT}lib/api/git.ts`;
const WORKTREES_HOME = `${CLIENT}data/projects/worktrees.ts`;

const RUNNER = ['packages/core/src/', 'packages/runtime/src/'];
const SCAN_HOME = 'packages/core/src/git/working-tree.ts';
/** The coordinator, and the diff's look inside a submodule, which is a folder of its own. */
const SCANNERS = ['packages/core/src/git/checkout-state.ts', 'packages/core/src/git/diff.ts'];
/** The binding itself. */
const NATIVE = 'packages/core/src/git/native.ts';
const SCAN = /\bscanWorkingTree\b/g;
const NATIVE_SCAN = /\.\s*getDiffSummary\b/g;

/** Where the file has the Git API. */
const CALL = /\bgitApi\b/g;

/** The lines where the file's code matches. */
function linesOf(source: string, pattern: RegExp): number[] {
  const code = stripComments(source);
  return [...code.matchAll(pattern)].map((match) => code.slice(0, match.index).split('\n').length);
}

/** Where the file reads the worktree list. */
const WORKTREE_LIST = /\b(?:worktreesApi|api)\s*\??\.\s*listWorktrees\b/g;

/** The scans of a runner's file that go around the coordinator. */
function classifyRunner(file: string, source: string): string[] {
  if (file === SCAN_HOME) return [];
  const lines = [
    ...(SCANNERS.includes(file) ? [] : linesOf(source, SCAN)),
    ...(file === NATIVE ? [] : linesOf(source, NATIVE_SCAN)),
  ];
  return lines.map(
    (line) =>
      `${file}:${line}: a scan of its own: ask getCheckoutScan, getStatusSummary or getDiffSummary of @funny/core/git`,
  );
}

/** Violations for one source file (repo-relative path). */
export function classify(file: string, source: string): string[] {
  if (RUNNER.some((root) => file.startsWith(root))) return classifyRunner(file, source);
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
  const service = 'packages/runtime/src/services/x.ts';
  checkFixtures(
    classify,
    [
      [`${HOME}actions.ts`, "import { gitApi } from '@/lib/api/git';"],
      [view, "import type { GraphRefDTO } from '@/lib/api/git';"],
      [view, '// gitApi.getGitStatus was called here'],
      [view, 'await api.createThread(input);'],
      [WORKTREES_HOME, 'worktreesApi.listWorktrees(id);'],
      [view, 'await api.removeWorktree(id, path);'],
      [SCAN_HOME, 'await native.getDiffSummary(cwd);'],
      [SCANNERS[0], 'await scanWorkingTree(cwd);'],
      [NATIVE, 'getDiffSummary: (cwd) => mod.getDiffSummary(cwd),'],
      [service, 'await getDiffSummary(cwd);'],
    ],
    [
      [view, "import { gitApi } from '@/lib/api/git';"],
      [`${CLIENT}lib/api.ts`, 'export const api = { ...gitApi };'],
      [WORKTREES_HOME, 'await gitApi.push(id);'],
      [view, 'await api.listWorktrees(id);'],
      [service, 'await scanWorkingTree(cwd);'],
      [service, 'await getNativeGit()?.getDiffSummary(cwd);'],
      [SCANNERS[0], 'await native.getDiffSummary(cwd);'],
    ],
  );
}

runCheck({
  root: ROOT,
  roots: [CLIENT, ...RUNNER],
  exclude: /\.(test|spec|stories)\.tsx?$/,
  classify,
  selfTest,
  name: 'git access',
  failure: 'Git asked outside its one place',
});
