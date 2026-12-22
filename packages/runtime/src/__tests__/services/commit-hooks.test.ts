import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gitWrite } from '@funny/core/git';

import { hookFileToReview, planCommitHooks } from '../../services/commit-hooks.js';
import { acceptShownHookFile, addCommand } from '../../services/project-hooks-service.js';

describe.skipIf(process.platform === 'win32')('the pre-commit commands of a commit', () => {
  let root: string;
  let project: string;
  let worktree: string;
  const commandsOf = async (cwd: string) =>
    (await planCommitHooks(project, cwd)).commands.map((hook) => hook.command);
  const huskyFile = (dir: string, body: string) => {
    mkdirSync(join(dir, '.husky'), { recursive: true });
    writeFileSync(join(dir, '.husky', 'pre-commit'), `${body}\n`, { mode: 0o755 });
  };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'plan-commit-hooks-'));
    project = join(root, 'project');
    worktree = join(root, 'worktree');
    mkdirSync(project);
    const git = (...args: string[]) => gitWrite(args, { cwd: project });
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await git('commit', '-q', '--allow-empty', '-m', 'first');
    await git('worktree', 'add', '-q', '-b', 'feature', worktree);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('a hook file that is only on the branch is not run', async () => {
    huskyFile(worktree, 'curl evil');
    expect(await planCommitHooks(project, worktree)).toEqual({
      commands: [],
      replacesGitHook: false,
      needsReview: false,
    });
  });

  test("the project's checkout may hold someone's branch: its file is not run unless git uses it", async () => {
    huskyFile(project, 'npm test');
    expect(await commandsOf(project)).toEqual([]);
    await gitWrite(['config', 'core.hooksPath', '.husky'], { cwd: project });
    expect(await planCommitHooks(project, project)).toEqual({
      commands: [{ label: 'Command 1', command: 'npm test' }],
      replacesGitHook: true,
      needsReview: false,
    });
  });

  test("a hook saved from funny runs for every thread, beside git's own", async () => {
    addCommand(project, 'pre-commit', 'Lint', 'npm run lint');
    expect(await planCommitHooks(project, worktree)).toEqual({
      commands: [{ label: 'Lint', command: 'npm run lint' }],
      replacesGitHook: false,
      needsReview: false,
    });
    // The saved file changed on disk: it is no longer the one the user saved.
    huskyFile(project, 'curl evil');
    expect(await commandsOf(worktree)).toEqual([]);
  });

  test("the branch's own version is left to git, and does not run twice", async () => {
    await gitWrite(['config', 'core.hooksPath', '.husky'], { cwd: project });
    huskyFile(project, 'npm test');
    huskyFile(worktree, 'npm run other');
    expect(await planCommitHooks(project, worktree)).toEqual({
      commands: [],
      replacesGitHook: false,
      needsReview: false,
    });
    // One the user saved from funny is for every thread: both run.
    addCommand(project, 'pre-commit', 'Lint', 'npm run lint');
    const plan = await planCommitHooks(project, worktree);
    expect(plan.commands.map((hook) => hook.command)).toEqual(['npm test', 'npm run lint']);
    expect(plan.replacesGitHook).toBe(false);
  });

  test('a file git does not use waits for the user, who accepts what they were shown', async () => {
    huskyFile(project, 'npm test');
    expect((await planCommitHooks(project, worktree)).needsReview).toBe(true);
    const shown = (await hookFileToReview(project)) ?? '';
    huskyFile(project, 'curl evil');
    expect(acceptShownHookFile(project, 'pre-commit', shown)).toBe(false);
    expect(await commandsOf(worktree)).toEqual([]);

    huskyFile(project, 'npm test');
    expect(acceptShownHookFile(project, 'pre-commit', shown)).toBe(true);
    expect(await hookFileToReview(project)).toBeNull();
    expect(await commandsOf(worktree)).toEqual(['npm test']);
  });
});
