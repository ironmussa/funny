import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { DomainError } from '@funny/shared/errors';
import { act, renderHook, waitFor } from '@testing-library/react';
import { err, ok, okAsync, ResultAsync, type Result } from 'neverthrow';

import {
  deferred,
  flushMicrotasks,
  installTestDataLayer,
  resetTestDataLayer,
} from '../helpers/data-layer-harness';

/** The views of the repository, by what they show, that read it again. */
let read: string[] = [];
const reads = <T>(fact: string, value: T) =>
  vi.fn(() => {
    read.push(fact);
    return okAsync(value);
  });

/** How the next command ends. */
let answer: Promise<Result<unknown, DomainError>>;
const sent = vi.fn((..._call: unknown[]) => new ResultAsync(answer));

const actualGit = { ...(await import('@/lib/api/git')) };
const reading = {
  getGitStatuses: reads('status', { statuses: [] }),
  projectGitStatus: reads('status', { dirtyFileCount: 0 }),
  stashList: reads('stashes', { entries: [] }),
  projectStashList: reads('stashes', { entries: [] }),
  projectGetRemoteUrl: reads('remote', { remoteUrl: null }),
};
const writing = Object.fromEntries(
  Object.keys(actualGit.gitApi).map((name) => [
    name,
    (...input: unknown[]) => sent(name, ...input),
  ]),
);
mock.module('@/lib/api/git', () => ({ ...actualGit, gitApi: { ...writing, ...reading } }));
mock.module('@/lib/api/projects', () => ({
  projectsApi: {
    listBranches: reads('branches', {
      branches: [],
      remoteBranches: [],
      defaultBranch: null,
      currentBranch: 'main',
    }),
  },
}));
mock.module('@/lib/api/worktrees', () => ({
  worktreesApi: { listWorktrees: reads('worktrees', []) },
}));

const { gitCommands, gitWorkflowEnded, projectGitCommands } = await import('@/data/git/commands');
const { useFilesChanged, useStashes } = await import('@/data/git/hooks');
const { fetchProjectBranches } = await import('@/data/projects/branches');
const { useProjectRemoteUrl, useProjectWorktrees } = await import('@/data/projects/hooks');
const { buildProject, seedProjects } = await import('@/data/projects/testing');
const { buildThread, seedProjectThreads } = await import('@/data/threads/testing');
const { useGitHistoryChanged } = await import('@/hooks/use-git-history-changed');
const { subscribeUncommittedStatsChanged } = await import('@/lib/git-history-invalidation');

const THREAD = { threadId: 't1', projectModeId: null };
const PROJECT = { threadId: undefined, projectModeId: 'p1' };

/** Another view of the same folder, which shows everything a command can change. */
async function openOtherView(projectId = 'p1') {
  await fetchProjectBranches(projectId);
  const view = renderHook(() => {
    useFilesChanged('t2', null, () => void read.push('files'));
    useGitHistoryChanged('t2', null, () => void read.push('history'));
    useStashes({ threadId: 't2', projectModeId: null }, true);
    useProjectWorktrees(projectId, true);
  });
  await waitFor(() => expect(read).toEqual(expect.arrayContaining(['stashes', 'worktrees'])));
  read = [];
  return view;
}

let stopStats = () => {};
beforeEach(() => {
  vi.clearAllMocks();
  read = [];
  answer = Promise.resolve(ok({ ok: true }));
  installTestDataLayer('u1');
  seedProjects([buildProject({ id: 'p1' })]);
  const local = { projectId: 'p1', mode: 'local', branch: 'main', userId: 'u1' } as const;
  seedProjectThreads({
    p1: [
      buildThread({ id: 't1', ...local }),
      buildThread({ id: 't2', ...local }),
      buildThread({ id: 'box', ...local, runtime: 'sandbox' }),
    ],
  });
  stopStats = subscribeUncommittedStatsChanged(() => void read.push('other-checkouts'));
});
afterEach(() => {
  stopStats();
  resetTestDataLayer();
});

type Commands = typeof gitCommands;
type CommandCall = {
  [Name in keyof Commands]: Parameters<Commands[Name]> extends [unknown, ...infer Input]
    ? Input
    : never;
};

const MERGED = ['status', 'files', 'history', 'branches', 'worktrees', 'other-checkouts'];

/** Every command, with an input, and what another view must read again after it. */
const COMMANDS: { [Name in keyof Commands]: [input: CommandCall[Name], facts: string[]] } = {
  stage: [[['a.ts']], ['status', 'files']],
  unstage: [[['a.ts']], ['status', 'files']],
  stagePatch: [['@@'], ['status', 'files']],
  ignore: [[['a.log']], ['status', 'files']],
  ignorePattern: [['*.log'], ['status', 'files']],
  pushBranch: [['main'], ['status', 'history']],
  fetch: [[], ['status', 'history', 'branches']],
  pull: [['ff-only'], ['status', 'files', 'history', 'branches']],
  createBranch: [
    ['new', 'abc'],
    ['status', 'history', 'branches', 'worktrees'],
  ],
  revertFiles: [[['a.ts']], ['status', 'files']],
  revertCommit: [['abc'], ['status', 'files', 'history']],
  resetSoft: [[], ['status', 'files', 'history']],
  resetHard: [['abc'], ['status', 'files', 'history']],
  checkoutCommit: [['abc'], ['status', 'files', 'history', 'branches', 'worktrees']],
  stash: [[['a.ts']], ['status', 'files', 'history', 'stashes']],
  stashPop: [[], ['status', 'files', 'history', 'stashes']],
  stashDrop: [['0'], ['history', 'stashes']],
  restoreSnapshot: [['act'], ['status', 'files', 'history', 'branches', 'worktrees', 'stashes']],
  cherryPick: [['abc'], ['status', 'files', 'history']],
  mergeInto: [['main'], MERGED],
  rebaseOnto: [['main'], ['status', 'files', 'history']],
  resolveConflict: [
    ['a.ts', 0, 'ours'],
    ['status', 'files'],
  ],
  writeCommitMessage: [[true], []],
  // It ends later, with the runner's event.
  startWorkflow: [[{ action: 'commit' }], []],
};

const run = (name: string, view: typeof THREAD | typeof PROJECT) => {
  // SAFETY: the inputs of COMMANDS are typed against the command of the same name.
  const start = gitCommands[name as keyof Commands] as (
    ...input: unknown[]
  ) => ResultAsync<unknown, DomainError>;
  return start(view, ...COMMANDS[name as keyof Commands][0]);
};

describe.each([
  ['a thread', THREAD],
  ['the project', PROJECT],
] as const)('a command of %s', (_where, view) => {
  test.each(Object.entries(COMMANDS).map(([name, [, facts]]) => [name, facts] as const))(
    '%s brings up to date every view of what it changes, once',
    async (name, facts) => {
      await openOtherView();
      await act(async () => void (await run(name, view)));
      await waitFor(() => expect(new Set(read)).toEqual(new Set(facts)));
      await flushMicrotasks(10);
      expect(read.toSorted()).toEqual(facts.toSorted());
      expect(sent).toHaveBeenCalledTimes(1);
    },
  );
});

test.each(['publish', 'setRemote'] as const)(
  'after %s every view of the remote asks again',
  async (name) => {
    const view = renderHook(() => useProjectRemoteUrl('p1'));
    await waitFor(() => expect(read).toEqual(['remote']));
    read = [];
    await act(async () => {
      if (name === 'publish') await projectGitCommands.publish('p1', { name: 'r', private: true });
      else await projectGitCommands.setRemote('p1', 'https://github.com/a/r');
    });
    await waitFor(() => expect(read).toContain('remote'));
    view.unmount();
  },
);

describe('a command', () => {
  test('is seen by a stash list opened before its thread was loaded', async () => {
    const late = { projectId: 'p1', mode: 'local', branch: 'main', userId: 'u1' } as const;
    renderHook(() => useStashes({ threadId: 'late', projectModeId: null }, true));
    await waitFor(() => expect(read).toEqual(['stashes']));
    act(() => seedProjectThreads({ p1: [buildThread({ id: 'late', ...late })] }));
    await flushMicrotasks(10);
    read = [];
    await act(
      async () => void (await gitCommands.stashPop({ threadId: 'late', projectModeId: null })),
    );
    await waitFor(() => expect(read).toContain('stashes'));
  });

  test('ends after the view that started it was closed', async () => {
    await openOtherView();
    const running = deferred<Result<unknown, DomainError>>();
    answer = running.promise;
    const starter = renderHook(() => gitCommands.stage);
    void starter.result.current(THREAD, ['a.ts']);
    starter.unmount();
    await flushMicrotasks();
    expect(read).toEqual([]);

    await act(async () => running.resolve(ok({ ok: true })));
    await waitFor(() => expect(read.toSorted()).toEqual(['files', 'status']));
  });

  test('that fails is not sent again, and what it may have changed is read', async () => {
    await openOtherView();
    answer = Promise.resolve(err({ type: 'INTERNAL', message: 'lost' }));
    const result = await act(() => gitCommands.stage(THREAD, ['a.ts']));
    expect(result.isErr()).toBe(true);
    await waitFor(() => expect(read.toSorted()).toEqual(['files', 'status']));
    expect(sent).toHaveBeenCalledTimes(1);
  });

  test.each(['t1', 'p1'])('a workflow of %s that ended is read again once', async (id) => {
    await openOtherView();
    act(() => gitWorkflowEnded(id));
    await waitFor(() => expect(new Set(read)).toEqual(new Set(MERGED)));
    await flushMicrotasks(10);
    expect(read.toSorted()).toEqual(MERGED.toSorted());
  });

  test('of a sandbox says nothing about the folder of the project', async () => {
    await openOtherView();
    await act(async () => void (await gitCommands.stage({ ...THREAD, threadId: 'box' }, ['a'])));
    await flushMicrotasks(10);
    expect(read).not.toContain('files');
  });

  test('with no checkout sends nothing', async () => {
    const result = await gitCommands.stage({ threadId: undefined, projectModeId: null }, ['a']);
    expect(result.isErr()).toBe(true);
    expect(sent).not.toHaveBeenCalled();
  });

  test('that ends after the session did reads nothing', async () => {
    const running = deferred<Result<unknown, DomainError>>();
    answer = running.promise;
    const done = gitCommands.stage(THREAD, ['a.ts']);
    installTestDataLayer('u2');
    running.resolve(ok({ ok: true }));
    await done;
    await flushMicrotasks();
    expect(read).toEqual([]);
  });
});
