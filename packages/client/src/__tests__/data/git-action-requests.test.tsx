import { afterAll, afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { Activity, FileDiffSummary } from '@funny/shared';
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';

import type { ConfirmDialogRequest } from '@/components/review-pane/ReviewDialogs';
import type { GitView } from '@/data/git/ask';

/**
 * What each Git action of the user sends: method, route and body, recorded at
 * the network (openspec `git-repository-per-checkout`, task 3.1). A mistake here
 * changes the wrong files, so the list was written against the code from before
 * the actions moved to `data/git/commands.ts`, and holds after it.
 */

interface Sent {
  method: string;
  path: string;
  body: unknown;
}

const sent: Sent[] = [];
/** Answers of the next writes, else `{ ok: true }`. */
let answers: (() => Response | Promise<Response>)[] = [];

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const realFetch = globalThis.fetch;
const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const { pathname } = new URL(String(input), 'http://localhost');
  const method = init?.method ?? 'GET';
  if (method === 'GET') return json({ orgs: [], remoteUrl: null, entries: [] });
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  sent.push({ method, path: pathname.replace(/^\/api/, ''), body });
  const answer = answers.shift();
  return answer ? answer() : json({ ok: true, remainingConflicts: 0, title: 't', body: 'b' });
};
// SAFETY: only the call signature of `fetch` is used by the transport.
globalThis.fetch = fakeFetch as typeof fetch;
// The transport keeps the window's `fetch` when it is loaded, so everything that
// loads it is imported below.
window.fetch = globalThis.fetch;

mock.module('@/components/ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const { installTestDataLayer, resetTestDataLayer } = await import('../helpers/data-layer-harness');
const { renderWithProviders } = await import('../helpers/render');
const { useReviewActions } = await import('@/hooks/use-review-actions');
const { useCommitActions } = await import('@/hooks/use-commit-actions');
const { useConfirmDialog } = await import('@/components/review-pane/use-confirm-dialog');
const { ReviewDialogs } = await import('@/components/review-pane/ReviewDialogs');
const { useStashState } = await import('@/hooks/use-stash-state');
const { useCommitWorkflow } = await import('@/hooks/use-commit-workflow');
const { useGenerateCommitMsg } = await import('@/hooks/use-generate-commit-msg');
const { useGitRemoteActions } = await import('@/hooks/use-git-remote-actions');
const { useBranchActions } = await import('@/components/commit-graph/use-branch-actions');
const { ChangedFilesSummary } = await import('@/components/thread/ChangedFilesSummary');
const { PublishRepoDialog } = await import('@/components/PublishRepoDialog');
const { restoreActivitySnapshot } = await import('@/data/activities/actions');
const { buildThread, seedProjectThreads } = await import('@/data/threads/testing');

beforeEach(() => {
  sent.length = 0;
  answers = [];
  installTestDataLayer('u1');
  seedProjectThreads({ p1: [buildThread({ id: 't1', projectId: 'p1', branch: 'main' })] });
});
afterEach(() => resetTestDataLayer());
afterAll(() => {
  globalThis.fetch = realFetch;
  window.fetch = realFetch;
});

const file = (path: string, staged = false): FileDiffSummary => ({
  path,
  status: 'modified',
  staged,
});

type Actions = ReturnType<typeof useReviewActions>;
interface ReviewArgs {
  checked?: string[];
  selectedFile?: string;
}

function reviewArgs(
  view: GitView,
  overrides: ReviewArgs = {},
): Parameters<typeof useReviewActions>[0] {
  return {
    hasGitContext: true,
    effectiveThreadId: view.threadId,
    projectModeId: view.projectModeId,
    summaries: [file('a.ts'), file('b.ts', true), file('dir/c.ts')],
    checkedFiles: new Set(overrides.checked ?? []),
    expandedFile: null,
    selectedFile: overrides.selectedFile ?? null,
    baseBranch: 'main',
    basePath: '/repo',
    setHasRebaseConflict: () => {},
    setConfirmDialog: () => {},
  };
}

/** Where an action runs, and what its routes start with. */
const TARGETS = [
  { name: 'a thread', threadId: 't1', projectModeId: null, base: '/git/t1' },
  { name: 'a project', threadId: undefined, projectModeId: 'p1', base: '/git/project/p1' },
];

describe.each(TARGETS)('the requests of $name', ({ threadId, projectModeId, base }) => {
  const target: GitView = { threadId, projectModeId };
  const post = (route: string, body?: unknown): Sent => ({
    method: 'POST',
    path: `${base}/${route}`,
    body,
  });

  function review(overrides: ReviewArgs = {}) {
    const args = reviewArgs(target, overrides);
    return renderHook(() => useReviewActions(args)).result;
  }

  test.each<[string, (actions: Actions) => Promise<unknown>, Sent, ReviewArgs?]>([
    [
      'stage a file',
      (actions) => actions.handleStageFile('a.ts'),
      post('stage', { paths: ['a.ts'] }),
    ],
    [
      'stage every file',
      (actions) => actions.handleStageSelected(),
      post('stage', { paths: ['a.ts', 'dir/c.ts'] }),
    ],
    [
      'stage the checked files',
      (actions) => actions.handleStageSelected(),
      post('stage', { paths: ['a.ts'] }),
      { checked: ['a.ts', 'b.ts'] },
    ],
    [
      'unstage a file',
      (actions) => actions.handleUnstageFile('b.ts'),
      post('unstage', { paths: ['b.ts'] }),
    ],
    [
      'unstage every file',
      (actions) => actions.handleUnstageAll(),
      post('unstage', { paths: ['b.ts'] }),
    ],
    [
      'stage lines',
      (actions) => actions.handleStagePatch('@@ -1 +1 @@'),
      post('stage-patch', { patch: '@@ -1 +1 @@' }),
    ],
    [
      'ignore a pattern',
      (actions) => actions.handleIgnore('*.log'),
      post('gitignore', { pattern: '*.log' }),
    ],
    [
      'ignore files',
      (actions) => actions.executeIgnoreFiles(target, ['a.ts', 'b.ts']),
      post('gitignore', { patterns: ['a.ts', 'b.ts'] }),
    ],
    [
      'revert a file',
      (actions) => actions.executeRevert(target, 'a.ts'),
      post('revert', { paths: ['a.ts'] }),
    ],
    [
      'discard files',
      (actions) => actions.executeDiscardAll(target, ['a.ts', 'dir/c.ts']),
      post('revert', { paths: ['a.ts', 'dir/c.ts'] }),
    ],
    ['undo the last commit', (actions) => actions.executeResetSoft(target), post('reset-soft')],
    [
      'resolve a conflict',
      (actions) => actions.handleResolveConflict(2, 'theirs'),
      post('conflict/resolve', { filePath: 'a.ts', blockIndex: 2, resolution: 'theirs' }),
      { selectedFile: 'a.ts' },
    ],
    ['stash everything', (actions) => actions.handleStash(), post('stash')],
    [
      'stash the checked files',
      (actions) => actions.handleStashSelected(),
      post('stash', { files: ['a.ts'] }),
      { checked: ['a.ts'] },
    ],
    ['pull', (actions) => actions.handlePull(), post('pull', { strategy: 'ff-only' })],
    [
      'pull and rebase',
      (actions) => actions.handlePullStrategyChosen('rebase'),
      post('pull', { strategy: 'rebase' }),
    ],
    ['fetch', (actions) => actions.handleFetchOrigin(), post('fetch')],
  ])('%s', async (...[, run, expected, overrides]) => {
    const result = review(overrides);
    await act(async () => void (await run(result.current)));
    expect(sent).toEqual([expected]);
  });

  test.each<[Parameters<ReturnType<typeof useCommitActions>['request']>[0], Sent]>([
    ['checkout', post('checkout-commit', { hash: 'abc' })],
    ['revert', post('revert-commit', { hash: 'abc' })],
    ['reset', post('reset-hard', { hash: 'abc' })],
    ['cherry-pick', post('cherry-pick', { hash: 'abc' })],
    ['merge-current-into', post('merge-current-into', { targetBranch: 'abc' })],
    ['rebase-current-onto', post('rebase-current-onto', { targetBranch: 'abc' })],
    ['drop-stash', post('stash/drop/0')],
  ])('%s, once confirmed', async (kind, expected) => {
    const { result } = renderHook(() =>
      useCommitActions({ effectiveThreadId: threadId, projectModeId }),
    );
    act(() => result.current.request(kind, 'abc'));
    expect(sent).toEqual([]);
    await act(() => result.current.confirm());
    expect(sent).toEqual([expected]);
  });

  test('push and create a branch from a commit', async () => {
    const { result } = renderHook(() =>
      useCommitActions({ effectiveThreadId: threadId, projectModeId }),
    );
    await act(() => result.current.pushBranch('feature'));
    await act(() => result.current.createBranch('new', 'abc'));
    expect(sent).toEqual([
      post('push-branch', { branch: 'feature' }),
      post('create-branch', { name: 'new', startPoint: 'abc' }),
    ]);
  });

  test('push and pull from the graph', async () => {
    const { result } = renderHook(() =>
      useBranchActions({
        hasGitContext: true,
        effectiveThreadId: threadId,
        projectModeId,
      }),
    );
    await act(() => result.current.pushBranch('feature'));
    await act(() => result.current.pullCurrentBranch('feature'));
    expect(sent).toEqual([
      post('push-branch', { branch: 'feature' }),
      post('pull', { strategy: 'ff-only' }),
    ]);
  });

  test('pop and drop a stash', async () => {
    const { result } = renderHook(() =>
      useStashState({
        hasGitContext: true,
        effectiveThreadId: threadId,
        projectModeId,
        currentBranch: 'main',
        reviewPaneOpen: true,
        reviewSubTab: 'changes',
      }),
    );
    await act(() => result.current.handleStashPop());
    await act(() => result.current.executeStashDrop(target, '3'));
    expect(sent).toEqual([post('stash/pop'), post('stash/drop/3')]);
  });

  describe('the commit workflow', () => {
    function workflow() {
      const noop = () => {};
      const args = {
        hasGitContext: true,
        effectiveThreadId: threadId,
        projectModeId,
        threadProjectId: 'p1',
        selectedProjectId: 'p1',
        summaries: [file('a.ts'), file('b.ts', true), file('c.ts', true)],
        checkedFiles: new Set(['a.ts', 'b.ts']),
        commitTitle: ' Title ',
        commitBody: ' Body ',
        draftId: null,
        setCommitTitle: noop,
        setCommitBody: noop,
        baseBranch: 'main',
        threadBranch: 'feature',
        currentBranch: 'feature',
      };
      return renderHook(() => useCommitWorkflow(args)).result;
    }

    test.each([
      ['commit', { amend: false }],
      ['amend', { amend: true }],
      ['commit-push', { amend: false }],
      ['commit-pr', { amend: false, prTitle: 'Title', prBody: 'Body' }],
      ['commit-merge', { amend: false, cleanup: true }],
    ] as const)('%s', async (action, extra) => {
      const result = workflow();
      act(() => result.current.setSelectedAction(action));
      await act(() => result.current.handleCommitAction());
      expect(sent).toEqual([
        post('workflow', {
          action,
          message: 'Title\n\nBody',
          filesToStage: ['a.ts'],
          filesToUnstage: ['c.ts'],
          cleanup: false,
          ...extra,
        }),
      ]);
    });

    test('push', async () => {
      const result = workflow();
      await act(() => result.current.handlePushOnly());
      expect(sent).toEqual([post('workflow', { action: 'push' })]);
    });

    test('merge into a branch', async () => {
      const result = workflow();
      act(() =>
        result.current.setMergeDialog({ targetBranch: 'main', branches: [], loading: false }),
      );
      await act(() => result.current.handleMergeWithTarget());
      expect(sent).toEqual([
        post('workflow', { action: 'merge', cleanup: true, targetBranch: 'main' }),
      ]);
    });

    test('open a pull request', async () => {
      const result = workflow();
      act(() => result.current.setPrDialog({ title: ' T ', body: ' B ' }));
      await act(() => result.current.handleCreatePROnly());
      expect(sent).toEqual([post('workflow', { action: 'create-pr', prTitle: 'T', prBody: 'B' })]);
    });
  });

  test('write a commit message', async () => {
    const { result } = renderHook(() =>
      useGenerateCommitMsg({
        hasGitContext: true,
        draftId: threadId ?? projectModeId,
        effectiveThreadId: threadId,
        projectModeId,
        setCommitTitle: () => {},
        setCommitBody: () => {},
      }),
    );
    await act(() => result.current.handleGenerateCommitMsg());
    expect(sent).toEqual([post('generate-commit-message', { includeUnstaged: true })]);
  });

  test('undo what an action removed', async () => {
    const activity: Activity = {
      id: 'act/1',
      userId: 'u1',
      runnerId: 'r1',
      kind: 'git.reset_hard',
      projectId: 'p1',
      threadId: threadId ?? null,
      title: 'Reset',
      status: 'succeeded',
      step: null,
      error: null,
      input: {},
      resultRef: null,
      origin: 'user',
      effects: null,
      startedAt: '2026-12-28T00:00:00Z',
      endedAt: '2026-12-28T00:00:01Z',
    };
    await restoreActivitySnapshot(activity);
    expect(sent).toEqual([post('undo/act%2F1')]);
  });
});

/** The review of a checkout, with a button that asks to confirm `request`. */
function Review({ view, request }: { view: GitView; request: ConfirmDialogRequest }) {
  const dialog = useConfirmDialog(view);
  const actions = useReviewActions(reviewArgs(view));
  const stash = useStashState({
    hasGitContext: true,
    effectiveThreadId: view.threadId,
    projectModeId: view.projectModeId,
    currentBranch: 'main',
    reviewPaneOpen: true,
    reviewSubTab: 'changes',
  });
  const noop = () => {};
  return (
    <>
      <button type="button" data-testid="ask" onClick={() => dialog.setConfirmDialog(request)} />
      <ReviewDialogs
        {...dialog}
        executeRevert={actions.executeRevert}
        executeDiscardAll={actions.executeDiscardAll}
        executeIgnoreFiles={actions.executeIgnoreFiles}
        executeResetSoft={actions.executeResetSoft}
        executeStashDrop={stash.executeStashDrop}
        pullStrategyDialog={{ open: false, errorMessage: '' }}
        setPullStrategyDialog={noop}
        handlePullStrategyChosen={async () => {}}
        prDialog={null}
        setPrDialog={noop}
        threadBranch="main"
        baseBranch="main"
        prInProgress={false}
        handleCreatePROnly={noop}
        mergeDialog={null}
        setMergeDialog={noop}
        currentBranch="main"
        mergeInProgress={false}
        handleMergeWithTarget={noop}
        publishProjectId="p1"
        publishProjectPath="/repo"
        publishDialogOpen={false}
        setPublishDialogOpen={noop}
        handlePublishSuccess={noop}
      />
    </>
  );
}

test.each<[ConfirmDialogRequest, string, unknown]>([
  [{ type: 'revert', path: 'a.ts' }, 'revert', { paths: ['a.ts'] }],
  [{ type: 'discard-all', paths: ['a.ts', 'b.ts'] }, 'revert', { paths: ['a.ts', 'b.ts'] }],
  [{ type: 'reset' }, 'reset-soft', undefined],
  [{ type: 'drop-stash', stashIndex: '2' }, 'stash/drop/2', undefined],
  [{ type: 'ignore', paths: ['a.ts'] }, 'gitignore', { patterns: ['a.ts'] }],
])('confirming %j acts once, on the checkout it was asked for', async (request, route, body) => {
  const { rerender } = renderWithProviders(
    <Review view={{ threadId: 't1', projectModeId: null }} request={request} />,
  );
  fireEvent.click(screen.getByTestId('ask'));
  const confirm = await screen.findByTestId('confirm-dialog-confirm');
  rerender(<Review view={{ threadId: 't2', projectModeId: null }} request={request} />);
  act(() => {
    confirm.click();
    confirm.click();
  });
  await act(async () => {});
  expect(sent).toEqual([{ method: 'POST', path: `/git/t1/${route}`, body }]);
});

test('undo the files a turn changed, from the conversation', async () => {
  renderWithProviders(<ChangedFilesSummary threadId="t1" files={[file('a.ts'), file('b.ts')]} />);
  fireEvent.click(screen.getByTestId('changed-files-undo'));
  await waitFor(() =>
    expect(sent).toEqual([
      { method: 'POST', path: '/git/t1/revert', body: { paths: ['a.ts', 'b.ts'] } },
    ]),
  );
});

test('publish a project, or give it a remote', async () => {
  const onSuccess = vi.fn();
  renderWithProviders(
    <PublishRepoDialog
      projectId="p1"
      projectPath="/home/me/repo"
      open
      onOpenChange={() => {}}
      onSuccess={onSuccess}
    />,
  );
  fireEvent.click(screen.getByTestId('publish-repo-submit'));
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByTestId('publish-tab-remote'));
  const url = 'https://github.com/me/repo.git';
  fireEvent.change(await screen.findByTestId('publish-remote-url'), {
    target: { value: url },
  });
  fireEvent.click(screen.getByTestId('publish-remote-submit'));
  await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(2));
  expect(sent).toEqual([
    { method: 'POST', path: '/git/project/p1/publish', body: { name: 'repo', private: true } },
    { method: 'POST', path: '/git/project/p1/remote', body: { url } },
  ]);
});

test('how to join diverged branches is answered for the checkout that asked', async () => {
  answers = [() => json({ error: 'Not possible to fast-forward, aborting.' }, 400)];
  const { result, rerender } = renderHook(
    (view: GitView) => useGitRemoteActions({ view, hasGitContext: true }),
    {
      initialProps: { threadId: 't1', projectModeId: null },
    },
  );
  await act(() => result.current.handlePull());
  expect(result.current.pullStrategyDialog.open).toBe(true);

  rerender({ threadId: 't2', projectModeId: null });
  await act(() => result.current.handlePullStrategyChosen('merge'));
  expect(sent).toEqual([
    { method: 'POST', path: '/git/t1/pull', body: { strategy: 'ff-only' } },
    { method: 'POST', path: '/git/t1/pull', body: { strategy: 'merge' } },
  ]);
});

test.each([
  ['revert', 'revert-commit'],
  ['reset', 'reset-hard'],
  ['checkout', 'checkout-commit'],
  ['cherry-pick', 'cherry-pick'],
] as const)('confirming %s acts once, on the checkout it was asked for', async (kind, route) => {
  const { result, rerender } = renderHook(
    (threadId: string) =>
      useCommitActions({
        effectiveThreadId: threadId,
        projectModeId: null,
      }),
    { initialProps: 't1' },
  );
  act(() => result.current.request(kind, 'abc'));
  rerender('t2');
  const { confirm } = result.current;
  await act(() => Promise.all([confirm(), confirm()]));
  expect(sent).toEqual([{ method: 'POST', path: `/git/t1/${route}`, body: { hash: 'abc' } }]);
});

test('a refused action is not sent again', async () => {
  answers = [() => json({ error: 'locked' }, 500), () => Promise.reject(new Error('lost'))];
  const { result } = renderHook(() =>
    useCommitActions({ effectiveThreadId: 't1', projectModeId: null }),
  );
  for (const kind of ['reset', 'checkout'] as const) {
    act(() => result.current.request(kind, 'abc'));
    await act(() => result.current.confirm());
  }
  expect(sent.map(({ path }) => path)).toEqual(['/git/t1/reset-hard', '/git/t1/checkout-commit']);
});
