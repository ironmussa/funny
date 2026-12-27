/**
 * The factory view's board layout (openspec factory-pipeline-board): runs in
 * stage columns, stage limits for one project, read-only cards, the layout
 * toggle and the Active filter.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { Thread } from '@funny/shared';
import type { FactoryQueueLane, FactoryUnsavedWorktree } from '@funny/shared/contracts/factory';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import type { ReactElement } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';

import { TooltipProvider } from '@/components/ui/tooltip';
import { buildFactoryRun } from '@/data/factory/testing';
import { getDataLayer } from '@/data/runtime';
import { buildThread } from '@/data/threads/testing';
import { LeftViewScope } from '@/hooks/use-left-view';
import type { FactoryQueueRun, FactoryRun, FactorySettings } from '@/lib/api/factory';

// happy-dom has no scrollIntoView; cmdk scrolls the highlighted row into view.
Element.prototype.scrollIntoView ??= () => {};

const mocks = ((): {
  queue: FactoryQueueRun[];
  lanes: FactoryQueueLane[];
  threads: Record<string, Thread>;
  /** How many times a card read its thread: one per card render. */
  threadReads: number;
  settings: Partial<FactorySettings> | null;
  navigate: ReturnType<typeof vi.fn>;
  control: ReturnType<typeof vi.fn>;
  markDone: ReturnType<typeof vi.fn>;
  syncLane: ReturnType<typeof vi.fn>;
  finishLane: ReturnType<typeof vi.fn>;
  setLaneBranches: ReturnType<typeof vi.fn>;
  hold: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
  /** Runs whose retry the server answers with unsaved work, unless discarding. */
  unsaved: Record<string, FactoryUnsavedWorktree[]>;
} => ({
  queue: [],
  lanes: [],
  threads: {},
  threadReads: 0,
  settings: null,
  navigate: vi.fn(),
  control: vi.fn(),
  markDone: vi.fn(),
  syncLane: vi.fn(),
  finishLane: vi.fn(),
  setLaneBranches: vi.fn(),
  hold: vi.fn(),
  release: vi.fn(),
  unsaved: {},
}))();

mock.module('@/data/factory/hooks', () => ({
  useFactoryQueueRuns: () => mocks.queue,
  useFactoryQueueLanes: () => mocks.lanes,
  useFactorySettings: () => mocks.settings,
}));
mock.module('@/lib/thread-selectors', () => ({
  useThreadById: (id: string | undefined) => {
    mocks.threadReads += 1;
    return id ? mocks.threads[id] : undefined;
  },
}));
mock.module('@/data/projects/hooks', () => ({
  useCanSteerProject: () => true,
  useProjectGitHubRepoUrl: () => undefined,
  useProjects: () => [
    { id: 'p1', name: 'funny' },
    { id: 'p2', name: 'other' },
  ],
}));
mock.module('@/data/factory/actions', () => ({
  approveFactoryMerge: () => okAsync(null),
  finishFactoryLane: (...args: unknown[]) => {
    mocks.finishLane(...args);
    return okAsync({
      lane: 'posthog',
      branch: 'lane/posthog',
      base: 'main',
      prNumber: 9,
      prUrl: '',
      resolving: false,
    });
  },
  setFactoryLaneBranches: (...args: unknown[]) => {
    mocks.setLaneBranches(...args);
    return okAsync({ baseBranch: null, finishBranch: 'qa', baseChanged: false });
  },
  syncFactoryLane: (...args: unknown[]) => {
    mocks.syncLane(...args);
    return okAsync({ outcome: 'retried' });
  },
  setFactoryRunChangeKind: () => ({ orTee: () => undefined }),
  setFactoryRunLintCleanup: () => ({ orTee: () => undefined }),
  markFactoryRunDone: (...args: unknown[]) => {
    mocks.markDone(...args);
    return okAsync(null);
  },
  holdFactoryRun: (...args: unknown[]) => {
    mocks.hold(...args);
    return okAsync(null);
  },
  releaseFactoryRun: (...args: unknown[]) => {
    mocks.release(...args);
    return okAsync(null);
  },
  controlFactoryRun: (...args: unknown[]) => {
    mocks.control(...args);
    return okAsync(null);
  },
  retryFactoryRun: (projectId: string, runId: string, discardUnsaved = false) => {
    mocks.control(discardUnsaved ? 'retry-discard' : 'retry', projectId, runId);
    const worktrees = discardUnsaved ? undefined : mocks.unsaved[runId];
    return okAsync(
      worktrees ? { outcome: 'unsaved-work', worktrees } : { outcome: 'retried', run: null },
    );
  },
  emptyFactory: () => okAsync({ cleared: 0, stopped: 0 }),
}));
// A card asks for the git status of its own thread.
const getGitStatuses = (() => vi.fn(() => okAsync({ statuses: [] })))();
const actualLibApiGit = { ...(await import('@/lib/api/git')) };
mock.module('@/lib/api/git', () => ({
  ...actualLibApiGit,
  gitApi: { ...actualLibApiGit.gitApi, getGitStatuses: getGitStatuses },
}));
mock.module('@/hooks/use-stable-navigate', () => ({ useStableNavigate: () => mocks.navigate }));
mock.module('@/hooks/use-minute-tick', () => ({ useMinuteTick: () => Date.now() }));
mock.module('@/lib/toast-error', () => ({ toastError: vi.fn() }));
mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (
      key: string,
      fallback?: string | Record<string, unknown>,
      vars?: Record<string, unknown>,
    ) => {
      const text = typeof fallback === 'string' ? fallback : key;
      const values = typeof fallback === 'string' ? vars : fallback;
      return text.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(values?.[name] ?? ''));
    },
  }),
}));

import {
  FACTORY_BOARD_COLUMNS,
  type FactoryBoardColumnId,
} from '@/components/factory-board/board-columns';
import { FactoryBoard } from '@/components/factory-board/FactoryBoard';
import { FactoryLanesPane } from '@/components/factory-board/FactoryLanesPane';
import { FactoryPhasesBoard } from '@/components/factory-board/FactoryPhasesBoard';
import { factoryRunDependencies } from '@/components/factory-board/run-dependencies';
import { FactoryQueueView } from '@/components/FactoryQueueView';
import { useFactoryViewStore } from '@/stores/factory-view-store';
import { useGitHubItemViewerStore } from '@/stores/github-item-viewer-store';

const recent = () => new Date(Date.now() - 3600_000).toISOString();
const implementStep = (threadId: string) => ({
  stepId: 'implement',
  threadId,
  provider: 'claude',
  model: 'opus',
  effort: null,
  permissionMode: 'autoEdit',
  allowedTools: null,
  disallowedTools: null,
  thread: 'continue' as const,
});

// `over` goes into the build, so the run's reason and controls follow what it sets.
const queueRun = (
  id: string,
  state: FactoryRun['state'],
  { projectId = 'p1', ...over }: Partial<FactoryQueueRun> = {},
) => ({
  ...buildFactoryRun({ id, state, completedAt: null, admittedAt: recent(), ...over }),
  projectId,
});

const renderBoard = (runs: FactoryQueueRun[], singleProjectId: string | null = null) =>
  render(
    <MemoryRouter>
      <TooltipProvider delay={0}>
        <FactoryBoard
          runs={runs}
          projectNameById={new Map([['p1', 'funny']])}
          now={Date.now()}
          singleProjectId={singleProjectId}
          onSelect={mocks.navigate}
        />
      </TooltipProvider>
    </MemoryRouter>,
  );

/** Renders and lets the async layout updates (scroll areas, popovers) settle inside act. */
const renderSettled = async (ui: ReactElement) => {
  const result = render(ui);
  await act(async () => {});
  return result;
};

/** Clicks a control that opens a popover, letting its positioning settle inside act. */
const clickSettled = (target: string | HTMLElement) =>
  act(async () => {
    fireEvent.click(typeof target === 'string' ? screen.getByTestId(target) : target);
  });

/**
 * Lets the requests the rendered cards made end inside act: a thread's status pin
 * asks which threads have a held message, and renders again with the answer.
 */
const settleRequests = () =>
  act(async () => {
    const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0));
    const { queryClient } = getDataLayer();
    while (queryClient.isFetching() > 0) await nextTurn();
    // query-core tells its readers on a timer, one turn after the request ended.
    await nextTurn();
  });

beforeEach(() => {
  mocks.queue = [];
  mocks.lanes = [];
  mocks.threads = {};
  mocks.settings = null;
  mocks.navigate = vi.fn();
  mocks.control = vi.fn();
  mocks.syncLane = vi.fn();
  mocks.finishLane = vi.fn();
  mocks.hold = vi.fn();
  mocks.release = vi.fn();
  mocks.unsaved = {};
  useFactoryViewStore.setState({ layout: 'list', hiddenColumns: [] });
  localStorage.clear();
});

describe('FactoryBoard', () => {
  test('places each run in its stage column', () => {
    renderBoard([
      queueRun('r1', 'reviewing'),
      queueRun('r2', 'waiting_ci'),
      queueRun('r3', 'failed'),
    ]);
    const inColumn = (column: string, id: string) =>
      within(screen.getByTestId(`factory-board-column-${column}`)).queryByTestId(
        `factory-board-card-${id}`,
      );
    expect(inColumn('review', 'r1')).not.toBeNull();
    expect(inColumn('pr', 'r2')).not.toBeNull();
    expect(inColumn('needs_person', 'r3')).not.toBeNull();
    expect(inColumn('review', 'r2')).toBeNull();
  });

  test('hides the columns the user hid, and the picker brings them back', async () => {
    const { FactoryBoardColumnsMenu } =
      await import('@/components/factory-board/FactoryViewToggles');
    useFactoryViewStore.setState({ hiddenColumns: ['merge', 'on_hold'] });
    renderBoard([queueRun('r1', 'reviewing')]);
    expect(screen.queryByTestId('factory-board-column-merge')).toBeNull();
    expect(screen.queryByTestId('factory-board-column-on_hold')).toBeNull();
    expect(screen.getByTestId('factory-board-column-review')).toBeTruthy();

    render(<FactoryBoardColumnsMenu />, { wrapper: TooltipProvider });
    fireEvent.click(screen.getByTestId('factory-board-columns-menu'));
    fireEvent.click(await screen.findByTestId('factory-board-columns-toggle-merge'));
    expect(useFactoryViewStore.getState().hiddenColumns).toEqual(['on_hold']);
    expect(await screen.findByTestId('factory-board-column-merge')).toBeTruthy();
    fireEvent.click(screen.getByTestId('factory-board-columns-show-all'));
    expect(useFactoryViewStore.getState().hiddenColumns).toEqual([]);
  });

  test('shows the factory limits only when one project is shown', () => {
    mocks.settings = { maxConcurrent: 20, stageLimits: { review: 5 } };
    const runs = [queueRun('a', 'working'), queueRun('b', 'fixing'), queueRun('c', 'reviewing')];
    const { unmount } = renderBoard(runs, 'p1');
    expect(screen.getByTestId('factory-board-limit-implementing').textContent).toBe('2/20');
    expect(screen.getByTestId('factory-board-limit-review').textContent).toBe('1/5');
    expect(screen.getByTestId('factory-board-limit-merge')).toBeTruthy();
    unmount();
    renderBoard(runs, null);
    expect(screen.queryByTestId('factory-board-limit-implementing')).toBeNull();
  });

  test('a run stuck behind a blocker says which one and why, and the blocker lists what it holds', async () => {
    const blocker = queueRun('r434', 'waiting_human', {
      issueNumber: 434,
      failureReason: 'integrate[integrate] failed: Could not commit the merge: \u001b[38;2;5m╭─╮',
    });
    const runs = [
      blocker,
      queueRun('r435', 'requested', {
        issueNumber: 435,
        waitReason: { kind: 'blocker-waiting-merge', blockers: [434] },
      }),
      queueRun('r436', 'requested', {
        issueNumber: 436,
        waitReason: { kind: 'blocker-in-progress', blockers: [435] },
      }),
    ];
    render(
      <TooltipProvider delay={0}>
        <FactoryBoard
          runs={runs}
          projectNameById={new Map([['p1', 'funny']])}
          now={Date.now()}
          singleProjectId={null}
          onSelect={mocks.navigate}
          dependencies={factoryRunDependencies(runs)}
        />
      </TooltipProvider>,
    );
    // What a run waits on or holds up is a chip on the footer line (beside the PR
    // and the issue): icon and count, the note in its tooltip.
    const stuckIcon = screen.getByTestId('factory-board-deps-r435');
    expect(stuckIcon.closest('[data-testid="factory-board-card-r435-footer"]')).toBeTruthy();
    expect(stuckIcon.className).toContain('text-status-warning');
    expect(stuckIcon.textContent).toBe('1');
    expect(screen.queryByTestId('factory-board-deps-r435-stuck-behind')).toBeNull();
    openTooltip(stuckIcon);
    const behind = await screen.findByTestId('factory-board-deps-r435-stuck-behind');
    expect(behind.textContent).toBe(
      'Stuck behind #434: integrate[integrate] failed: Could not commit the merge:',
    );
    // The tooltip keeps its own text color, like every other chip's.
    expect(behind.className).not.toContain('text-status-warning');
    fireEvent.click(screen.getByTestId('factory-board-deps-r435-issue-434'));
    expect(mocks.navigate).toHaveBeenCalledWith(blocker);
    fireEvent.pointerLeave(stuckIcon, { pointerType: 'mouse' });
    fireEvent.blur(stuckIcon);

    const blocksIcon = screen.getByTestId('factory-board-deps-r434');
    expect(blocksIcon.closest('[data-testid="factory-board-card-r434-footer"]')).toBeTruthy();
    expect(blocksIcon.textContent).toBe('2');
    openTooltip(blocksIcon);
    expect((await screen.findByTestId('factory-board-deps-r434-blocks')).textContent).toBe(
      'Blocks #435 · then #436',
    );
    // The parked blocker's reason is its red error icon, named by the problem, not a line of its own.
    const problem = screen.getByTestId('factory-board-problem-r434');
    expect(problem.getAttribute('aria-label')).toBe('Integrate failed');
    expect(problem.closest('[data-testid="factory-board-card-r434-footer"]')).toBeTruthy();
    openTooltip(problem);
    expect((await screen.findByTestId('factory-board-problem-r434-title')).textContent).toBe(
      'Integrate failed',
    );
    expect(screen.getByTestId('factory-board-problem-r434-detail').textContent).not.toBe('');
    // #436 waits on #435, which is only queued: not stuck, it says it waits, as its label does.
    const waitsIcon = screen.getByTestId('factory-board-deps-r436');
    expect(waitsIcon.className).not.toContain('text-status-warning');
    expect(waitsIcon.getAttribute('aria-label')).toBe('Waiting for');
    expect(screen.queryByTestId('factory-board-deps-r436-stuck-behind')).toBeNull();
    openTooltip(waitsIcon);
    expect((await screen.findByTestId('factory-board-deps-r436-waiting-for')).textContent).toBe(
      'Waiting for #435',
    );
  });

  test("a run's pull request shows as the sidebar's PR chip: state icon and number", () => {
    renderBoard([
      queueRun('r1', 'reviewing', { prUrl: 'https://github.com/o/r/pull/443' }),
      queueRun('r2', 'merged', { prUrl: 'https://github.com/o/r/pull/440' }),
    ]);
    const open = screen.getByTestId('factory-board-pr-r1');
    expect(open.textContent).toBe('#443');
    // The chip opens funny's PR view; the icon beside it goes to GitHub.
    expect(open.getAttribute('href')).toBeNull();
    expect(screen.getByTestId('factory-board-pr-r1-external').getAttribute('href')).toBe(
      'https://github.com/o/r/pull/443',
    );
    expect(screen.getByTestId('factory-board-pr-r1-icon-OPEN')).toBeTruthy();
    expect(screen.getByTestId('factory-board-pr-r2-icon-MERGED')).toBeTruthy();
  });

  // Regression: the cards read a git status nothing declared, so it was only
  // there while every loaded project was asked whole on each connect.
  test('a card asks the git status of its own thread, and of no other', async () => {
    getGitStatuses.mockClear();
    mocks.threads['t-impl'] = buildThread({ id: 't-impl', projectId: 'p1' });
    renderBoard([
      queueRun('r1', 'reviewing', {
        threadIds: ['t-impl'],
        stepOptions: [implementStep('t-impl')],
      }),
      queueRun('r2', 'requested', { projectId: 'p2' }),
    ]);

    await waitFor(() => expect(getGitStatuses).toHaveBeenCalledTimes(1));
    expect(getGitStatuses).toHaveBeenCalledWith('p1', expect.any(AbortSignal), ['t-impl']);
  });

  test("a run's issue number sits in the footer beside the PR, not repeated in the title", () => {
    mocks.threads['t-impl'] = buildThread({ id: 't-impl', title: '[Factory] #556 Lint rule' });
    renderBoard([
      queueRun('r1', 'merged', {
        issueNumber: 556,
        issueTitle: 'Add lint rule for exports',
        threadIds: ['t-impl'],
        stepOptions: [implementStep('t-impl')],
        prUrl: 'https://github.com/o/r/pull/557',
        completedAt: recent(),
      }),
      queueRun('r2', 'requested', {
        issueNumber: 558,
        issueTitle: 'Queued issue title',
      }),
    ]);

    const mergedCard = screen.getByTestId('factory-board-card-r1');
    expect(mergedCard.textContent).toContain('Add lint rule for exports');
    expect(mergedCard.textContent).not.toContain('#556 Add lint rule for exports');
    const mergedFooter = within(mergedCard).getByTestId('factory-board-card-r1-footer');
    const linkedIssue = within(mergedFooter).getByTestId('factory-board-issue-r1');
    expect(linkedIssue.textContent).toBe('#556');
    // Muted, the issue reads apart from the PR and the unpushed commits; the icon,
    // in the state color, says a merged run closed it.
    expect(linkedIssue).toHaveClass('text-muted-foreground');
    expect(within(mergedFooter).getByTestId('factory-board-issue-r1-icon-closed')).toHaveClass(
      'text-status-violet',
    );
    const openIssue = screen.getByTestId('factory-board-issue-r2');
    expect(openIssue).toHaveClass('text-muted-foreground');
    expect(screen.getByTestId('factory-board-issue-r2-icon-open')).toHaveClass(
      'text-status-success',
    );
    expect(
      within(mergedFooter).getByTestId('factory-board-issue-r1-external').getAttribute('href'),
    ).toBe('https://github.com/o/r/issues/556');
    fireEvent.click(linkedIssue);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(useGitHubItemViewerStore.getState().target).toMatchObject({
      kind: 'issue',
      number: 556,
    });
    useGitHubItemViewerStore.getState().close();

    const queuedCard = screen.getByTestId('factory-board-card-r2');
    expect(within(queuedCard).getByTestId('factory-board-open-r2').textContent).toBe(
      'Queued issue title',
    );
    const queuedIssue = within(
      within(queuedCard).getByTestId('factory-board-card-r2-footer'),
    ).getByTestId('factory-board-issue-r2');
    expect(queuedIssue.textContent).toBe('#558');
    expect(queuedIssue.getAttribute('href')).toBeNull();
  });

  // Chips could not be told apart from the buttons beside them: a card shows
  // no chips, and its actions are buttons under the footer.
  test('a card shows no chips, and a held run is approved from a button under its footer', async () => {
    renderBoard([
      queueRun('r1', 'waiting_human', {
        lane: 'payments',
        baseBranch: 'feature/payments',
        laneConflicts: [{ lane: 'search', paths: ['src/router.ts'] }],
        failureReason: 'high risk',
        risk: {
          headSha: 'a'.repeat(40),
          level: 'high',
          reasons: ['big'],
          changedLines: 900,
          paths: [],
        },
      }),
      queueRun('r2', 'requested', {
        waitReason: { kind: 'base-missing', blockers: [], detail: 'factory/old' },
      }),
    ]);
    for (const chip of ['state', 'lane', 'lane-conflicts', 'agent-asked', 'asks-again']) {
      expect(screen.queryByTestId(`factory-board-${chip}-r1`)).toBeNull();
    }
    expect(screen.queryByTestId('factory-board-state-r2')).toBeNull();
    // The button sits after the footer line, not among the card's facts.
    const card = screen.getByTestId('factory-board-card-r1');
    const footer = within(card).getByTestId('factory-board-card-r1-footer');
    const approve = within(card).getByTestId('factory-board-button-approve-merge-r1');
    expect(footer.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(footer).queryByTestId('factory-board-button-approve-merge-r1')).toBeNull();
    // It asks to confirm, and never opens the run's panel.
    fireEvent.click(approve);
    expect(await screen.findByTestId('confirm-dialog-confirm')).toBeTruthy();
    expect(mocks.navigate).not.toHaveBeenCalled();
    // A run with nothing to approve has no button row.
    expect(screen.queryByTestId('factory-board-button-approve-merge-r2')).toBeNull();
  });

  test('a card shows no step strip: the column says the step', () => {
    renderBoard([
      queueRun('r1', 'working', {
        flowSteps: ['triage', 'implement', 'review'],
        currentStep: 'implement',
      }),
    ]);
    expect(screen.getByTestId('factory-board-card-r1')).toBeTruthy();
    expect(screen.queryByTestId('factory-board-progress-r1')).toBeNull();
  });

  test("a run with a thread is the thread's kanban card: the PR, its threads in its menu, and the run's chips", async () => {
    mocks.threads['t-impl'] = buildThread({ id: 't-impl', title: '[Factory] #434 Thread recap' });
    const run = queueRun('r1', 'waiting_human', {
      threadIds: ['t-impl'],
      stepOptions: [implementStep('t-impl')],
      prUrl: 'https://github.com/o/r/pull/443',
      failureReason: 'review failed',
    });
    renderBoard([run]);
    const card = screen.getByTestId('factory-board-card-r1');
    expect(card.textContent).toContain('[Factory] #434 Thread recap');
    // Each of the run's threads has its own worktree, so no powerline: the
    // card's menu links its threads, and the footer holds the PR.
    const footer = within(card).getByTestId('factory-board-card-r1-footer');
    expect(within(card).queryByTestId('factory-board-thread-link-t-impl')).toBeNull();
    expect(within(footer).queryByTestId('kanban-card-powerline-t-impl')).toBeNull();
    expect(within(footer).getByTestId('kanban-card-pr-t-impl').textContent).toBe('#443');
    const issue = within(footer).getByTestId('factory-board-issue-r1');
    expect(issue.textContent).toBe(`#${run.issueNumber}`);
    expect(within(footer).getByTestId('factory-board-issue-r1-external').getAttribute('href')).toBe(
      `https://github.com/o/r/issues/${run.issueNumber}`,
    );
    expect(screen.queryByTestId('factory-board-pr-r1')).toBeNull();
    expect(within(card).getByTestId('kanban-card-more-t-impl')).toBeTruthy();
    expect(card.getAttribute('draggable')).toBe('false');
    // The run's actions live in the card's own three-dot menu, not as buttons on the card.
    expect(screen.queryByTestId('factory-board-retry-r1')).toBeNull();
    fireEvent.click(card);
    expect(mocks.navigate).toHaveBeenCalledWith(run);
    fireEvent.click(within(card).getByTestId('kanban-card-more-t-impl'));
    const threadLink = await screen.findByTestId('factory-board-thread-link-t-impl');
    // The run's threads sit at the bottom of the menu, after its actions.
    const retry = await screen.findByTestId('factory-board-retry-r1');
    expect(
      retry.compareDocumentPosition(threadLink) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await clickSettled(retry);
    expect(mocks.control).toHaveBeenCalledWith('retry', 'p1', 'r1');
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
  });

  test("a thread in the card's menu opens its thread, not the run panel", async () => {
    mocks.threads['t-impl'] = buildThread({ id: 't-impl', title: '[Factory] #434 Thread recap' });
    const run = queueRun('r1', 'working', {
      threadIds: ['t-impl'],
      stepOptions: [implementStep('t-impl')],
    });
    renderBoard([run]);
    fireEvent.click(screen.getByTestId('kanban-card-more-t-impl'));
    fireEvent.click(await screen.findByTestId('factory-board-thread-link-t-impl'));
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(String(mocks.navigate.mock.calls[0]?.[0])).toContain('/threads/t-impl');
  });

  // A run triage handed to a person has no implementer, so its card had no way
  // to the thread whose answer the person must judge.
  test('a run waiting on a person links its last thread on the card, without opening the run panel', () => {
    const run = queueRun('r1', 'needs_info', {
      triage: { decision: 'needs_info', at: recent(), threadId: 't-triage', items: ['Which?'] },
    });
    renderBoard([run]);
    const link = screen.getByTestId('factory-board-last-thread-r1');
    // An icon only: the role is its accessible name, not text on the card.
    expect(link.textContent).toBe('');
    expect(link.getAttribute('aria-label')).toBe('Triage');
    fireEvent.click(link);
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(String(mocks.navigate.mock.calls[0]?.[0])).toContain('/threads/t-triage');
  });

  // Opening a thread from the queue must keep the queue as a column beside
  // the thread, not drop the factory view for the thread list.
  test('in the factory view, the card opens its thread beside the queue', () => {
    const run = queueRun('r1', 'needs_info', {
      triage: { decision: 'needs_info', at: recent(), threadId: 't-triage', items: ['Which?'] },
    });
    render(
      <MemoryRouter>
        <TooltipProvider delay={0}>
          <LeftViewScope value="factory">
            <FactoryBoard
              runs={[run]}
              projectNameById={new Map([['p1', 'funny']])}
              now={Date.now()}
              singleProjectId={null}
              onSelect={mocks.navigate}
            />
          </LeftViewScope>
        </TooltipProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('factory-board-last-thread-r1'));
    const target = String(mocks.navigate.mock.calls[0]?.[0]);
    expect(target).toContain('/threads/t-triage');
    expect(target).toContain('left=factory');
  });

  test('the card links the latest thread the run started: the reviewer after the implementer', async () => {
    mocks.threads['t-impl'] = buildThread({ id: 't-impl', title: '[Factory] #434 Thread recap' });
    const run = queueRun('r1', 'reviewing', {
      threadIds: ['t-impl'],
      stepOptions: [implementStep('t-impl')],
      roleThreads: [{ role: 'review', threadId: 't-rev', startedAt: recent() }],
    });
    renderBoard([run]);
    await settleRequests();
    expect(screen.getByTestId('factory-board-last-thread-r1').getAttribute('aria-label')).toBe(
      'Reviewer',
    );
  });

  test('a queued run with no thread links none', () => {
    renderBoard([queueRun('r1', 'requested')]);
    expect(screen.queryByTestId('factory-board-last-thread-r1')).toBeNull();
  });

  test('cards cannot be dragged, and opening one selects the run', () => {
    const run = queueRun('r1', 'working', { threadIds: ['t-impl'] });
    renderBoard([run]);
    expect(screen.getByTestId('factory-board-card-r1').getAttribute('draggable')).toBe('false');
    fireEvent.click(screen.getByTestId('factory-board-open-r1'));
    expect(mocks.navigate).toHaveBeenCalledWith(run);
  });

  test('like a kanban card, the whole card opens the run, but its menu and links do not', async () => {
    const run = queueRun('r1', 'waiting_human', {
      failureReason: 'review failed',
      prUrl: 'https://github.com/o/r/pull/9',
    });
    renderBoard([run]);
    fireEvent.click(screen.getByTestId('factory-board-card-r1'));
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByTestId('factory-board-card-r1'), { key: 'Enter' });
    expect(mocks.navigate).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTestId('factory-board-more-r1'));
    await clickSettled(await screen.findByTestId('factory-board-retry-r1'));
    expect(mocks.control).toHaveBeenCalledWith('retry', 'p1', 'r1');
    fireEvent.click(screen.getByTestId('factory-board-pr-r1'));
    expect(mocks.navigate).toHaveBeenCalledTimes(2);
  });

  test('a run without an issue shows its schedule in place of the issue number, and no issue link', () => {
    renderBoard([
      queueRun('sched', 'working', {
        issueNumber: null,
        source: 'schedule',
        triggerName: 'Nightly audit',
        flowName: 'audit',
        prUrl: 'https://github.com/o/r/pull/9',
      }),
      queueRun('once', 'working', { issueNumber: null, source: 'run_now', flowName: 'audit' }),
    ]);
    expect(screen.getByTestId('factory-board-open-sched').textContent).toBe(
      'Nightly audit · audit',
    );
    // No separate issue or schedule line: the title names it.
    expect(screen.queryByTestId('factory-board-issue-sched')).toBeNull();
    expect(screen.queryByTestId('factory-board-ref-sched')).toBeNull();
  });

  // The agent found nothing to change: the member agrees from the card's menu.
  test('a run that ended with no change offers Archive next to Retry, after a confirmation', async () => {
    renderBoard([queueRun('r1', 'no_change', { completedAt: recent() })]);
    const card = screen.getByTestId('factory-board-card-r1');
    fireEvent.click(within(card).getByTestId('factory-board-more-r1'));
    expect(await screen.findByTestId('factory-board-retry-r1')).toBeTruthy();
    const archive = screen.getByTestId('factory-board-mark-done-r1');
    expect(archive.textContent).toContain('Archive');
    fireEvent.click(archive);
    expect(mocks.markDone).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));
    expect(mocks.markDone).toHaveBeenCalledWith('p1', 'r1');
    expect(mocks.control).not.toHaveBeenCalled();
  });

  // #532: its issue was closed as a duplicate; nothing else takes the run out of "Needs a person".
  // #611: Stop ended a run with no way back; a stopped run is retried too.
  test('a stopped run offers Retry and Archive', async () => {
    renderBoard([
      queueRun('r1', 'stopped', {
        completedAt: recent(),
        threadIds: ['t1'],
        controls: ['retry', 'mark-done', 'hold'],
      }),
    ]);
    const card = screen.getByTestId('factory-board-card-r1');
    fireEvent.click(within(card).getByTestId('factory-board-more-r1'));
    expect(await screen.findByTestId('factory-board-retry-r1')).toBeTruthy();
    fireEvent.click(screen.getByTestId('factory-board-mark-done-r1'));
    fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));
    expect(mocks.markDone).toHaveBeenCalledWith('p1', 'r1');
  });

  test('a run that failed offers no "Mark as done"', async () => {
    renderBoard([queueRun('r1', 'failed', { completedAt: recent() })]);
    const card = screen.getByTestId('factory-board-card-r1');
    fireEvent.click(within(card).getByTestId('factory-board-more-r1'));
    expect(await screen.findByTestId('factory-board-retry-r1')).toBeTruthy();
    expect(screen.queryByTestId('factory-board-mark-done-r1')).toBeNull();
  });

  // Blocked upstream: the member puts it on hold, with why, out of "Needs a person".
  test('a failed run is put on hold with the reason the member gives', async () => {
    renderBoard([queueRun('r1', 'failed', { completedAt: recent() })]);
    const card = screen.getByTestId('factory-board-card-r1');
    fireEvent.click(within(card).getByTestId('factory-board-more-r1'));
    fireEvent.click(await screen.findByTestId('factory-board-hold-r1'));
    const confirm = await screen.findByTestId('factory-hold-confirm');
    // No reason, no hold.
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('factory-hold-reason'), {
      target: { value: 'blocked by an upstream bug' },
    });
    fireEvent.click(confirm);
    expect(mocks.hold).toHaveBeenCalledWith('p1', 'r1', 'blocked by an upstream bug');
    // The dialog is a portal, but its React events bubble through the
    // component tree: rendered inside the card, a click in it opened the run.
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  test('a run on hold is in the On hold column, not Needs a person, and offers Release', async () => {
    renderBoard([
      queueRun('r1', 'on_hold', {
        completedAt: recent(),
        hold: { reason: 'upstream bug', userId: 'u1', at: recent(), from: 'failed' },
      }),
    ]);
    const column = screen.getByTestId('factory-board-column-on_hold');
    const card = within(column).getByTestId('factory-board-card-r1');
    expect(
      within(screen.getByTestId('factory-board-column-needs_person')).queryByTestId(
        'factory-board-card-r1',
      ),
    ).toBeNull();
    fireEvent.click(within(card).getByTestId('factory-board-more-r1'));
    fireEvent.click(await screen.findByTestId('factory-board-release-r1'));
    expect(mocks.release).toHaveBeenCalledWith('p1', 'r1');
    // A held run may also be given up (openspec factory-run-vocabulary).
    expect(screen.getByTestId('factory-board-stop-r1')).toBeTruthy();
  });

  // #611: a member pressed Stop expecting a pause, and the run ended. Stop now
  // says what it does, and that the run can be retried, before it happens.
  test('Stop says the run ends and can be retried, and stops only once confirmed', async () => {
    renderBoard([queueRun('r1', 'working')]);
    const card = screen.getByTestId('factory-board-card-r1');
    fireEvent.click(within(card).getByTestId('factory-board-more-r1'));
    fireEvent.click(await screen.findByTestId('factory-board-stop-r1'));
    expect(mocks.control).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('you can retry it later');
    fireEvent.click(await screen.findByTestId('confirm-dialog-confirm'));
    expect(mocks.control).toHaveBeenCalledWith('stop', 'p1', 'r1');
  });

  test('a run that ended done is in the Done column', () => {
    renderBoard([
      queueRun('fin', 'done', { issueNumber: null, triggerName: 'Nightly', completedAt: recent() }),
    ]);
    expect(
      within(screen.getByTestId('factory-board-column-done')).queryByTestId(
        'factory-board-card-fin',
      ),
    ).not.toBeNull();
  });

  test('old finished runs stay in Done, after the recent ones', () => {
    renderBoard([
      queueRun('old', 'merged', { completedAt: '2020-01-01T00:00:00.000Z' }),
      queueRun('new', 'merged', { completedAt: recent() }),
    ]);
    const done = screen.getByTestId('factory-board-column-done');
    const cards = within(done)
      .getAllByTestId(/^factory-board-card-(new|old)$/)
      .map((card) => card.dataset.testid);
    expect(cards).toEqual(['factory-board-card-new', 'factory-board-card-old']);
    expect(screen.queryByTestId('factory-board-done-hidden')).toBeNull();
  });

  // One state per column: every column pages its cards in as it scrolls, none has a button.
  const STATE_OF_COLUMN: Record<FactoryBoardColumnId, FactoryRun['state']> = {
    queue: 'requested',
    triage: 'triaging',
    implementing: 'working',
    pr: 'pr_open',
    review: 'reviewing',
    merge: 'merging',
    delivery: 'waiting_human',
    needs_person: 'waiting_human',
    on_hold: 'on_hold',
    done: 'merged',
  };
  const longColumn = (column: FactoryBoardColumnId) =>
    Array.from({ length: 60 }, (_, i) =>
      queueRun(`${column}-${i}`, STATE_OF_COLUMN[column], {
        issueNumber: 1000 + i,
        queueOrder: i,
        completedAt: column === 'done' ? new Date(Date.now() - i * 60_000).toISOString() : null,
        delivery: column === 'delivery',
      }),
    );
  const cardsIn = (column: FactoryBoardColumnId) =>
    within(screen.getByTestId(`factory-board-column-${column}`)).queryAllByTestId(
      new RegExp(`^factory-board-card-${column}-\\d+$`),
    );

  /** Sees its target in view as soon as it observes it: the end of the list was reached. */
  class InViewObserver implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin = '';
    readonly scrollMargin = '';
    readonly thresholds: readonly number[] = [];
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      const entry: Partial<IntersectionObserverEntry> = { isIntersecting: true, target };
      this.callback([entry as IntersectionObserverEntry], this);
    }
    disconnect() {}
    unobserve() {}
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }

  for (const column of FACTORY_BOARD_COLUMNS) {
    test(`the ${column} column shows a page, then loads the rest as it scrolls`, () => {
      // Without an IntersectionObserver the sentinel never fires: the first page only.
      renderBoard(longColumn(column));
      expect(cardsIn(column)).toHaveLength(50);
      const columnEl = screen.getByTestId(`factory-board-column-${column}`);
      expect(within(columnEl).getByTestId(`factory-board-more-${column}`)).toBeTruthy();
      expect(within(columnEl).queryByRole('button', { name: /show .* more/i })).toBeNull();
    });

    test(`scrolling to the end of the ${column} column loads its next page`, () => {
      const original = globalThis.IntersectionObserver;
      globalThis.IntersectionObserver = InViewObserver;
      try {
        renderBoard(longColumn(column));
        expect(cardsIn(column)).toHaveLength(60);
        expect(screen.queryByTestId(`factory-board-more-${column}`)).toBeNull();
      } finally {
        globalThis.IntersectionObserver = original;
      }
    });
  }
});

/** Opens a tooltip the way a mouse would. */
function openTooltip(trigger: HTMLElement) {
  fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
  fireEvent.mouseEnter(trigger);
  fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
  fireEvent.focus(trigger);
}

describe('state dot and selection', () => {
  test('a run waiting on a person shows a state dot, not a clock or the thread pin; a finished run shows a muted gray dot', () => {
    mocks.threads = { t1: buildThread({ id: 't1', projectId: 'p1', status: 'completed' }) };
    renderBoard([
      queueRun('stopped', 'stopped', { threadIds: [] }),
      queueRun('merged', 'merged', { threadIds: ['t1'], completedAt: recent() }),
      queueRun('waiting', 'waiting_human', { threadIds: ['t1'] }),
    ]);
    // Finished runs show a neutral gray dot; Done's chip (Stopped, Merged) says how they ended.
    const stoppedDot = screen.getByTestId('factory-board-dot-stopped');
    expect(stoppedDot.getAttribute('data-state')).toBe('stopped');
    expect(stoppedDot.className).toContain('bg-muted-foreground');
    const mergedDot = screen.getByTestId('factory-board-dot-merged');
    expect(mergedDot.getAttribute('data-state')).toBe('merged');
    expect(mergedDot.className).toContain('bg-muted-foreground');
    expect(screen.getByTestId('factory-board-dot-waiting').getAttribute('data-state')).toBe(
      'waiting_human',
    );
  });

  test('a run whose triage is still working shows the triage thread pin, not the run dot', async () => {
    mocks.threads = { 't-tri': buildThread({ id: 't-tri', projectId: 'p1', status: 'running' }) };
    renderBoard([
      queueRun('triaging', 'triaging', {
        threadIds: [],
        roleThreads: [{ role: 'triage', threadId: 't-tri', startedAt: recent() }],
      }),
    ]);
    await settleRequests();
    expect(screen.queryByTestId('factory-board-dot-triaging')).toBeNull();
  });

  test('picking runs offers retry to the retryable ones and stop to the unfinished ones', async () => {
    mocks.queue = [
      queueRun('broken', 'failed'),
      queueRun('busy', 'working'),
      queueRun('merged', 'merged', { completedAt: recent() }),
    ];
    render(
      <MemoryRouter initialEntries={['/factory?view=board']}>
        <TooltipProvider>
          <FactoryQueueView />
        </TooltipProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('factory-bulk-actions')).toBeNull();
    // Every card (including finished runs) keeps its dot slot without collapsing.
    expect(
      screen.getByTestId('factory-board-select-merged').closest('[data-collapsed]'),
    ).toBeNull();
    expect(
      screen.getByTestId('factory-board-select-broken').closest('[data-collapsed]'),
    ).toBeNull();
    for (const id of ['broken', 'busy', 'merged']) {
      fireEvent.click(screen.getByTestId(`factory-board-select-${id}`));
    }
    // Picking a run does not open it.
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('factory-bulk-count')).toHaveTextContent('3 selected');
    expect(screen.getByTestId('factory-bulk-retry')).toHaveTextContent('Retry (1)');
    expect(screen.getByTestId('factory-bulk-stop')).toHaveTextContent('Stop (1)');

    await clickSettled('factory-bulk-retry');
    expect(mocks.control.mock.calls).toEqual([['retry', 'p1', 'broken']]);
    // The selection clears once the action is sent.
    expect(screen.queryByTestId('factory-bulk-actions')).toBeNull();

    fireEvent.click(screen.getByTestId('factory-board-select-busy'));
    await clickSettled('factory-bulk-stop');
    await clickSettled('confirm-dialog-confirm');
    expect(mocks.control.mock.calls.at(-1)).toEqual(['stop', 'p1', 'busy']);
  });

  // Several picked runs whose earlier worktrees hold unsaved work are asked
  // about once, together; the others are retried at once.
  test('retrying picked runs asks once to discard the unsaved work of the blocked ones', async () => {
    mocks.queue = [
      queueRun('clean', 'failed'),
      queueRun('dirty-a', 'failed', { issueNumber: 2138, issueTitle: 'IndexedDB closed' }),
      queueRun('dirty-b', 'failed', { issueNumber: 2142, issueTitle: 'NetworkFailure' }),
    ];
    mocks.unsaved = {
      'dirty-a': [
        { worktreePath: '/wt/factory-issue-2138', dirtyFileCount: 2, unpushedCommitCount: 0 },
      ],
      'dirty-b': [
        { worktreePath: '/wt/factory-issue-2142', dirtyFileCount: 5, unpushedCommitCount: 1 },
      ],
    };
    render(
      <MemoryRouter initialEntries={['/factory?view=board']}>
        <TooltipProvider>
          <FactoryQueueView />
        </TooltipProvider>
      </MemoryRouter>,
    );
    for (const id of ['clean', 'dirty-a', 'dirty-b']) {
      fireEvent.click(screen.getByTestId(`factory-board-select-${id}`));
    }
    fireEvent.click(screen.getByTestId('factory-bulk-retry'));

    // One dialog, naming both blocked runs and what each worktree holds.
    const list = await screen.findByTestId('factory-discard-retry-list');
    expect(within(list).getByTestId('factory-discard-retry-run-dirty-a')).toHaveTextContent(
      '#2138 IndexedDB closed',
    );
    expect(within(list).getByTestId('factory-discard-retry-run-dirty-b')).toHaveTextContent(
      'factory-issue-2142: 5 uncommitted file(s), 1 unpushed commit(s)',
    );
    expect(within(list).queryByTestId('factory-discard-retry-run-clean')).toBeNull();

    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    await waitFor(() => expect(screen.queryByTestId('factory-discard-retry-list')).toBeNull());
    expect(mocks.control.mock.calls.filter(([action]) => action === 'retry-discard')).toEqual([
      ['retry-discard', 'p1', 'dirty-a'],
      ['retry-discard', 'p1', 'dirty-b'],
    ]);
  });

  test('cancelling the discard leaves the blocked runs alone', async () => {
    mocks.unsaved = {
      'dirty-a': [{ worktreePath: '/wt/a', dirtyFileCount: 1, unpushedCommitCount: 0 }],
    };
    renderBoard([queueRun('dirty-a', 'failed')]);
    fireEvent.click(screen.getByTestId('factory-board-more-dirty-a'));
    fireEvent.click(await screen.findByTestId('factory-board-retry-dirty-a'));
    await screen.findByTestId('factory-discard-retry-list');
    fireEvent.click(screen.getByTestId('confirm-dialog-cancel'));
    await waitFor(() => expect(screen.queryByTestId('factory-discard-retry-list')).toBeNull());
    expect(mocks.control.mock.calls).toEqual([['retry', 'p1', 'dirty-a']]);
  });
});

describe('time on the board', () => {
  const minAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
  const timing = (step: string, start: number, end: number | null) => ({
    step,
    visit: '1',
    attempt: 1,
    status: end === null ? ('running' as const) : ('succeeded' as const),
    startedAt: minAgo(start),
    finishedAt: end === null ? null : minAgo(end),
  });

  test("a card's info chip says its project and how long the run has been in its step, or waiting for it", async () => {
    renderBoard([
      queueRun('rev', 'reviewing', {
        currentStep: 'review',
        stepTimings: [timing('review', 120, null)],
      }),
      queueRun('mrg', 'merging', { currentStep: 'merge', stepTimings: [timing('review', 60, 20)] }),
      queueRun('none', 'working', { currentStep: 'implement' }),
    ]);
    // Neither the project nor the step time is text on the card: both are in the
    // info chip's tooltip, on the footer line.
    const info = screen.getByTestId('factory-board-info-rev');
    expect(info.closest('[data-testid="factory-board-card-rev-footer"]')).toBeTruthy();
    expect(screen.queryByTestId('factory-board-time-rev')).toBeNull();
    openTooltip(info);
    expect(await screen.findByTestId('factory-board-info-rev-project')).toHaveTextContent('funny');
    expect(screen.getByTestId('factory-board-time-rev')).toHaveTextContent('In review 2h');
    fireEvent.pointerLeave(info, { pointerType: 'mouse' });
    fireEvent.blur(info);

    openTooltip(screen.getByTestId('factory-board-info-mrg'));
    expect(await screen.findByTestId('factory-board-time-mrg')).toHaveTextContent(
      'Waiting for merge 20m',
    );
    // A run with no step timing has the project only.
    openTooltip(screen.getByTestId('factory-board-info-none'));
    expect(await screen.findByTestId('factory-board-info-none-project')).toBeInTheDocument();
    expect(screen.queryByTestId('factory-board-info-none-step')).toBeNull();
  });

  test('a column header shows the median time in its stage, none without timings', () => {
    renderBoard([
      queueRun('a', 'merged', { completedAt: minAgo(1), stepTimings: [timing('review', 20, 10)] }),
      queueRun('b', 'merged', { completedAt: minAgo(1), stepTimings: [timing('review', 70, 30)] }),
      queueRun('c', 'merged', { completedAt: minAgo(1), stepTimings: [timing('review', 200, 80)] }),
    ]);
    expect(screen.getByTestId('factory-board-median-review')).toHaveTextContent('40m');
    expect(screen.queryByTestId('factory-board-median-merge')).toBeNull();
  });
});

describe('FactoryQueueView layouts', () => {
  test('filters apply to the board, and the layout survives a remount', async () => {
    mocks.queue = [
      queueRun('busy', 'working'),
      queueRun('merged', 'merged', { completedAt: recent() }),
    ];
    const { unmount } = await renderSettled(
      <MemoryRouter>
        <TooltipProvider>
          <FactoryQueueView />
        </TooltipProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('factory-view-layout-board'));
    expect(screen.getByTestId('factory-board')).toBeTruthy();
    expect(screen.getByTestId('factory-board-card-merged')).toBeTruthy();
    await clickSettled('factory-view-active-filter');
    fireEvent.click(screen.getByTestId('factory-view-show-active'));
    expect(screen.queryByTestId('factory-board-card-merged')).toBeNull();
    expect(screen.getByTestId('factory-board-card-busy')).toBeTruthy();
    unmount();

    await renderSettled(
      <MemoryRouter>
        <TooltipProvider>
          <FactoryQueueView />
        </TooltipProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('factory-board')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('funny:factory-view-layout') ?? '{}').state.layout).toBe(
      'board',
    );
  });

  test('the analytics layout shows the figures, the filters only change the integration ones', async () => {
    mocks.queue = [
      queueRun('busy', 'working', { startedAt: recent() }),
      queueRun('other', 'merged', { projectId: 'p2', startedAt: recent(), completedAt: recent() }),
    ];
    await renderSettled(
      <MemoryRouter initialEntries={['/factory?project=p1']}>
        <TooltipProvider>
          <FactoryQueueView />
        </TooltipProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('factory-view-health')).toBeNull();
    await clickSettled('factory-view-layout-analytics');
    expect(screen.getByTestId('factory-analytics')).toBeTruthy();
    expect(screen.queryByTestId('factory-view-list')).toBeNull();
    expect(screen.getByTestId('factory-view-health-in-flight')).toHaveTextContent('1');
    expect(screen.getByTestId('factory-view-health-merged-day')).toHaveTextContent('1');
    expect(screen.getByTestId('factory-metric-runs')).toHaveTextContent('1');
  });

  test('a link names the filters and the layout, and changing them updates the link', async () => {
    mocks.queue = [
      queueRun('busy', 'working'),
      queueRun('broken', 'failed'),
      queueRun('other', 'failed', { projectId: 'p2' }),
    ];
    function LocationProbe() {
      return <output data-testid="location">{useLocation().search}</output>;
    }
    const search = () => new URLSearchParams(screen.getByTestId('location').textContent ?? '');
    await renderSettled(
      <MemoryRouter initialEntries={['/factory?filterProjects=p1&status=failed&view=board']}>
        <TooltipProvider>
          <FactoryQueueView />
          <LocationProbe />
        </TooltipProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('factory-board')).toBeTruthy();
    expect(screen.getByTestId('factory-board-card-broken')).toBeTruthy();
    expect(screen.queryByTestId('factory-board-card-busy')).toBeNull();
    expect(screen.queryByTestId('factory-board-card-other')).toBeNull();

    await clickSettled('factory-view-active-filter');
    fireEvent.click(screen.getByTestId('factory-view-show-active'));
    expect(search().get('active')).toBe('1');
    fireEvent.click(screen.getByTestId('factory-view-clear-filters'));
    const params = search();
    expect(params.get('filterProjects')).toBeNull();
    expect(params.get('status')).toBeNull();
    expect(params.get('view')).toBe('board');
  });

  test('projects are picked in the app toolbar (or Ctrl+K), not in the view', async () => {
    mocks.queue = [queueRun('mine', 'working')];
    await renderSettled(
      <MemoryRouter initialEntries={['/factory?view=board']}>
        <TooltipProvider>
          <FactoryQueueView />
        </TooltipProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('factory-view-project-filter')).toBeNull();
    expect(screen.queryByTestId('factory-view-project-scope')).toBeNull();
  });
});

// openspec factory-lanes D10: the lane filter lists the factories' lanes, per project.
describe('FactoryQueueView lane filter', () => {
  const lane = (projectId: string, name: string): FactoryQueueLane => ({
    projectId,
    name,
    label: `lane:${name}`,
    branch: `lane/${name}`,
    branchUrl: null,
    repoUrl: null,
    resolvedBaseBranch: 'master',
    resolvedFinishBranch: 'master',
    baseBranch: null,
    finishBranch: null,
    state: 'active',
    ciWarning: null,
    syncState: 'idle',
    syncPrNumber: null,
    syncPrUrl: null,
    syncThreadId: null,
    syncAttempts: 0,
    syncError: null,
    lastSyncedAt: null,
    finishPrNumber: null,
    finishPrUrl: null,
    finishState: 'idle',
    finishThreadId: null,
    finishAnalysisThreadId: null,
    finishError: null,
    conflicts: null,
    conflictsNote: null,
    openRunCount: 0,
    mergedRunCount: 0,
    readyToFinish: false,
    finishUpToDate: false,
    delivery: null,
    finishReview: null,
    finishComments: { waiting: 0, followUps: [] },
  });
  const renderView = () =>
    renderSettled(
      <MemoryRouter>
        <TooltipProvider>
          <FactoryQueueView />
        </TooltipProvider>
      </MemoryRouter>,
    );
  const openFilter = () => clickSettled('factory-view-lane-filter');

  test('no lane anywhere: the filter is hidden', async () => {
    mocks.queue = [queueRun('busy', 'working')];
    await renderView();
    expect(screen.queryByTestId('factory-view-lane-filter')).toBeNull();
  });

  test('a lane with no loaded run is an option, with its label and branch', async () => {
    mocks.queue = [queueRun('busy', 'working')];
    mocks.lanes = [lane('p1', 'auth')];
    await renderView();
    await openFilter();
    const option = screen.getByTestId('factory-view-lane-filter-option-p1:auth');
    expect(option).toHaveTextContent('auth');
    expect(option).toHaveTextContent('lane:auth → lane/auth');
  });

  test('two projects with a lane of the same name: two options, each keeping its own runs', async () => {
    mocks.queue = [
      queueRun('a1', 'working', { lane: 'auth' }),
      queueRun('a2', 'working', { lane: 'auth', projectId: 'p2' }),
    ];
    mocks.lanes = [lane('p1', 'auth'), lane('p2', 'auth')];
    await renderView();
    await openFilter();
    expect(screen.getByTestId('factory-view-lane-filter-option-p1:auth')).toHaveTextContent(
      'auth · funny',
    );
    fireEvent.click(screen.getByTestId('factory-view-lane-filter-option-p2:auth'));
    expect(screen.queryByTestId('factory-view-run-a1')).toBeNull();
    expect(screen.getByTestId('factory-view-run-a2')).toBeTruthy();
  });

  // The lanes are in a popup of the header: nothing above the columns.
  test('the board shows no lane strip above the runs', async () => {
    mocks.queue = [queueRun('done', 'done')];
    mocks.lanes = [{ ...lane('p1', 'posthog'), readyToFinish: true }];
    await renderView();
    expect(screen.queryByTestId('factory-view-lane-p1:posthog')).toBeNull();
    expect(screen.queryByTestId('factory-lanes-pane')).toBeNull();
  });

  test("the header's button opens the lanes in a popup, and opening a lane's thread closes it", async () => {
    mocks.lanes = [{ ...lane('p1', 'posthog'), syncState: 'resolving', syncThreadId: 'sync-1' }];
    await renderView();
    fireEvent.click(screen.getByTestId('factory-view-lanes-open'));
    const dialog = await screen.findByTestId('factory-lanes-dialog');
    fireEvent.click(within(dialog).getByTestId('factory-view-lane-sync-thread-p1:posthog'));
    expect(mocks.navigate).toHaveBeenCalledWith(expect.stringContaining('/threads/sync-1'));
    await waitFor(() => expect(screen.queryByTestId('factory-lanes-dialog')).toBeNull());
  });

  test('with more than eight lanes the menu gets a search field that narrows the options', async () => {
    mocks.queue = [queueRun('busy', 'working')];
    mocks.lanes = Array.from({ length: 9 }, (_, i) => lane('p1', `lane${i}`)).concat(
      lane('p1', 'payments'),
    );
    await renderView();
    await openFilter();
    fireEvent.change(screen.getByTestId('factory-view-lane-filter-search'), {
      target: { value: 'paym' },
    });
    expect(screen.getByTestId('factory-view-lane-filter-option-p1:payments')).toBeTruthy();
    expect(screen.queryByTestId('factory-view-lane-filter-option-p1:lane0')).toBeNull();
  });

  test('a few lanes: no search field', async () => {
    mocks.lanes = [lane('p1', 'auth')];
    await renderView();
    await openFilter();
    expect(screen.queryByTestId('factory-view-lane-filter-search')).toBeNull();
  });
});

// openspec factory-lanes D4: the lanes list has every lane, with the actions on its branch.
describe('FactoryLanesPane', () => {
  const lane = (projectId: string, name: string): FactoryQueueLane => ({
    projectId,
    name,
    label: `lane:${name}`,
    branch: `lane/${name}`,
    branchUrl: null,
    repoUrl: null,
    resolvedBaseBranch: 'master',
    resolvedFinishBranch: 'master',
    baseBranch: null,
    finishBranch: null,
    state: 'active',
    ciWarning: null,
    syncState: 'idle',
    syncPrNumber: null,
    syncPrUrl: null,
    syncThreadId: null,
    syncAttempts: 0,
    syncError: null,
    lastSyncedAt: null,
    finishPrNumber: null,
    finishPrUrl: null,
    finishState: 'idle',
    finishThreadId: null,
    finishAnalysisThreadId: null,
    finishError: null,
    conflicts: null,
    conflictsNote: null,
    openRunCount: 0,
    mergedRunCount: 0,
    readyToFinish: false,
    finishUpToDate: false,
    delivery: null,
    finishReview: null,
    finishComments: { waiting: 0, followUps: [] },
  });
  const renderPane = (entry = '/factory') =>
    renderSettled(
      <MemoryRouter initialEntries={[entry]}>
        <TooltipProvider>
          <FactoryLanesPane />
        </TooltipProvider>
      </MemoryRouter>,
    );

  beforeEach(() => {
    mocks.lanes = [];
    mocks.syncLane.mockClear();
    mocks.finishLane.mockClear();
  });

  test('no lane: an empty state', async () => {
    await renderPane();
    expect(screen.getByTestId('factory-lanes-empty')).toBeTruthy();
  });

  test('the search filters the lanes by branch or pull request, and says when none matches', async () => {
    mocks.lanes = [
      lane('p1', 'auth'),
      { ...lane('p1', 'posthog'), resolvedFinishBranch: 'qa', finishPrNumber: 2183 },
    ];
    await renderPane();
    const input = screen.getByTestId('factory-lanes-search-input');
    fireEvent.change(input, { target: { value: 'QA' } });
    expect(screen.queryByTestId('factory-view-lane-p1:auth')).toBeNull();
    expect(screen.getByTestId('factory-view-lane-p1:posthog')).toBeTruthy();
    fireEvent.change(input, { target: { value: '#2183' } });
    expect(screen.getByTestId('factory-view-lane-p1:posthog')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'lane/auth' } });
    expect(screen.getByTestId('factory-view-lane-p1:auth')).toBeTruthy();
    expect(screen.queryByTestId('factory-view-lane-p1:posthog')).toBeNull();
    fireEvent.change(input, { target: { value: 'nothing-like-it' } });
    expect(screen.getByTestId('factory-lanes-no-match')).toBeTruthy();
  });

  test('the sync action says when the lane was last synced, or that it never was', async () => {
    mocks.lanes = [
      { ...lane('p1', 'auth'), lastSyncedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() },
      lane('p1', 'payments'),
    ];
    await renderPane();
    const synced = screen.getByTestId('factory-view-lane-sync-action-p1:auth');
    // Icon only: its name and the last sync are its label (and its tooltip), not row text.
    expect(synced).toHaveTextContent('');
    expect(synced.getAttribute('aria-label')).toContain('Sync with base');
    expect(synced.getAttribute('aria-label')).toContain('Last sync');
    expect(
      screen.getByTestId('factory-view-lane-sync-action-p1:payments').getAttribute('aria-label'),
    ).toContain('No sync recorded');
    expect(screen.getByTestId('factory-view-lane-p1:auth')).not.toHaveTextContent('Last sync');
  });

  test('a lane branch links to GitHub, finished or not, when the repository is known', async () => {
    mocks.lanes = [
      {
        ...lane('p1', 'auth'),
        branchUrl: 'https://github.com/acme/app/tree/lane/auth',
        repoUrl: 'https://github.com/acme/app',
      },
      {
        ...lane('p1', 'done'),
        state: 'finished',
        branchUrl: 'https://github.com/acme/app/tree/lane/done',
        repoUrl: 'https://github.com/acme/app',
      },
      lane('p1', 'payments'),
    ];
    await renderPane();
    const link = screen.getByTestId('factory-view-lane-branch-p1:auth');
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('https://github.com/acme/app/tree/lane/auth');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(screen.getByTestId('factory-view-lane-branch-base-p1:auth').getAttribute('href')).toBe(
      'https://github.com/acme/app/tree/master',
    );
    expect(screen.getByTestId('factory-view-lane-branch-p1:done').getAttribute('href')).toBe(
      'https://github.com/acme/app/tree/lane/done',
    );
    // The separate GitHub button is gone: the branch is the link.
    expect(screen.queryByTestId('factory-view-lane-github-p1:auth')).toBeNull();
    // No repository known: the chip is not a link.
    expect(screen.getByTestId('factory-view-lane-branch-p1:payments').tagName).toBe('BUTTON');
  });

  const hoverChip = (trigger: HTMLElement) => {
    fireEvent.pointerEnter(trigger, { pointerType: 'mouse' });
    fireEvent.mouseEnter(trigger);
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
    fireEvent.mouseMove(trigger);
  };

  test('hovering a lane branch shows its card, with the branch on GitHub', async () => {
    mocks.lanes = [
      {
        ...lane('p1', 'auth'),
        branchUrl: 'https://github.com/acme/app/tree/lane/auth',
        repoUrl: 'https://github.com/acme/app',
        resolvedFinishBranch: 'release/qa',
        openRunCount: 1,
        mergedRunCount: 4,
        finishPrNumber: 12,
        finishPrUrl: 'https://github.com/acme/app/pull/12',
      },
    ];
    await renderPane();

    hoverChip(screen.getByTestId('factory-view-lane-branch-p1:auth'));
    const card = await screen.findByTestId('factory-view-lane-branch-p1:auth-detail');
    expect(card).toHaveTextContent('lane/auth');
    expect(card).toHaveTextContent('1 open · 4 merged');
    expect(card).toHaveTextContent('Final PR open');
    expect(screen.getByTestId('factory-view-lane-branch-p1:auth-finish-pr')).toHaveAttribute(
      'href',
      'https://github.com/acme/app/pull/12',
    );
    expect(screen.getByTestId('factory-view-lane-branch-p1:auth-detail-github')).toHaveAttribute(
      'href',
      'https://github.com/acme/app/tree/lane/auth',
    );

    // The base and finish branches link from the repository, slashes kept.
    hoverChip(screen.getByTestId('factory-view-lane-branch-finish-p1:auth'));
    expect(
      await screen.findByTestId('factory-view-lane-branch-finish-p1:auth-detail-github'),
    ).toHaveAttribute('href', 'https://github.com/acme/app/tree/release/qa');
  });

  test('a lane branch card has no GitHub link when the repository is not known', async () => {
    mocks.lanes = [lane('p1', 'payments')];
    await renderPane();
    hoverChip(screen.getByTestId('factory-view-lane-branch-base-p1:payments'));
    expect(
      await screen.findByTestId('factory-view-lane-branch-base-p1:payments-detail'),
    ).toHaveTextContent('master');
    expect(
      screen.queryByTestId('factory-view-lane-branch-base-p1:payments-detail-github'),
    ).toBeNull();
  });

  test('a lane shows its base branch, its runs, its conflicts and its CI warning', async () => {
    mocks.lanes = [
      {
        ...lane('p1', 'auth'),
        baseBranch: 'develop',
        resolvedBaseBranch: 'develop',
        resolvedFinishBranch: 'release',
        openRunCount: 2,
        mergedRunCount: 5,
        conflicts: [{ lane: 'payments', paths: ['src/api.ts', 'src/db.ts'] }],
        ciWarning: 'Workflows do not run on lane/* branches.',
      },
      lane('p1', 'docs'),
    ];
    await renderPane();
    expect(screen.getByTestId('factory-view-lane-base-p1:auth')).toHaveTextContent('develop');
    expect(screen.getByTestId('factory-view-lane-runs-p1:auth')).toHaveTextContent(
      '2 open · 5 merged',
    );
    expect(screen.getByTestId('factory-view-lane-conflicts-p1:auth')).toHaveTextContent(
      'Conflicts with 1 lane',
    );
    expect(screen.getByTestId('factory-view-lane-ci-warning-p1:auth')).toHaveTextContent(
      'CI may not run',
    );
    expect(screen.getByTestId('factory-view-lane-finish-p1:auth')).toHaveTextContent('release');
    // A lane with no base of its own shows the branch it falls back to; nothing to warn about.
    expect(screen.getByTestId('factory-view-lane-base-p1:docs')).toHaveTextContent('master');
    expect(screen.getByTestId('factory-view-lane-finish-p1:docs')).toHaveTextContent('master');
    expect(screen.queryByTestId('factory-view-lane-conflicts-p1:docs')).toBeNull();
    expect(screen.queryByTestId('factory-view-lane-ci-warning-p1:docs')).toBeNull();
    // A lane that conflicts needs a person: it comes first.
    const rows = screen.getAllByTestId(/^factory-view-lane-p1:/);
    expect(rows[0]?.getAttribute('data-testid')).toBe('factory-view-lane-p1:auth');
  });

  test('a lane whose conflict check could not run says so', async () => {
    mocks.lanes = [{ ...lane('p1', 'auth'), conflictsNote: 'git is too old on the runner' }];
    await renderPane();
    expect(screen.getByTestId('factory-view-lane-conflicts-note-p1:auth')).toHaveTextContent(
      'Conflicts not checked',
    );
  });

  test('a lane being synced links to its sync thread', async () => {
    mocks.lanes = [
      { ...lane('p1', 'auth'), syncState: 'needs_human', syncThreadId: 't-sync', syncAttempts: 3 },
      { ...lane('p1', 'docs'), syncThreadId: 't-old' },
    ];
    await renderPane();
    const link = screen.getByTestId('factory-view-lane-sync-thread-p1:auth');
    expect(link.getAttribute('aria-label')).toContain('Open the sync thread');
    expect(link.getAttribute('aria-label')).toContain('Attempt 3');
    // A sync at rest: its old thread is not offered.
    expect(screen.queryByTestId('factory-view-lane-sync-thread-p1:docs')).toBeNull();
  });

  test('a lane at rest is listed too, and can be synced with its base', async () => {
    mocks.lanes = [lane('p1', 'auth')];
    await renderPane();
    const row = screen.getByTestId('factory-view-lane-p1:auth');
    expect(row).toHaveTextContent('lane/auth');
    expect(screen.getByTestId('factory-view-lane-sync-state-p1:auth')).toHaveTextContent('Idle');
    // The branch, its actions and its state share one line; the branch has no copy button.
    expect(screen.queryByTestId('factory-view-lane-copy-branch-p1:auth')).toBeNull();
    // The actions are one button group on the line of the branch and the state.
    const group = screen.getByTestId('factory-view-lane-actions-p1:auth');
    const state = screen.getByTestId('factory-view-lane-sync-state-p1:auth');
    expect(group.getAttribute('role')).toBe('group');
    expect(group.contains(screen.getByTestId('factory-view-lane-sync-action-p1:auth'))).toBe(true);
    expect(group.parentElement).toBe(state.parentElement);
    fireEvent.click(screen.getByTestId('factory-view-lane-sync-action-p1:auth'));
    await waitFor(() => expect(mocks.syncLane).toHaveBeenCalledWith('p1', 'auth'));
  });

  test('a lane whose sync needs a person shows its error, pull request and retry', async () => {
    mocks.lanes = [
      {
        ...lane('p1', 'posthog'),
        syncState: 'needs_human',
        syncPrNumber: 2161,
        syncPrUrl: 'https://github.com/o/r/pull/2161',
        syncError: 'The checks of the sync pull request #2161 fail (Semgrep).',
      },
    ];
    await renderPane();
    const row = screen.getByTestId('factory-view-lane-p1:posthog');
    expect(row).toHaveTextContent('Sync needs attention');
    expect(row).toHaveTextContent('The checks of the sync pull request #2161 fail (Semgrep).');
    expect(screen.getByTestId('factory-view-lane-sync-pr-p1:posthog-external')).toHaveAttribute(
      'href',
      'https://github.com/o/r/pull/2161',
    );
    fireEvent.click(screen.getByTestId('factory-view-lane-sync-action-p1:posthog'));
    await waitFor(() => expect(mocks.syncLane).toHaveBeenCalledWith('p1', 'posthog'));
  });

  test('a sync under way or waiting for a GitHub limit has no sync button (the factory re-runs it)', async () => {
    mocks.lanes = [
      {
        ...lane('p1', 'posthog'),
        syncState: 'checking',
        syncPrNumber: 2161,
        syncError: 'GitHub Actions budget exhausted: the checks cannot run.',
      },
    ];
    await renderPane();
    expect(screen.getByTestId('factory-view-lane-sync-state-p1:posthog')).toHaveTextContent(
      'Waiting for GitHub',
    );
    expect(screen.queryByTestId('factory-view-lane-sync-action-p1:posthog')).toBeNull();
  });

  test('a lane whose runs all ended is ready to merge, with the button that opens its final pull request', async () => {
    mocks.lanes = [{ ...lane('p1', 'posthog'), readyToFinish: true }];
    await renderPane();
    expect(screen.getByTestId('factory-view-lane-sync-state-p1:posthog')).toHaveTextContent(
      'Ready to merge',
    );
    fireEvent.click(screen.getByTestId('factory-view-lane-finish-action-p1:posthog'));
    await waitFor(() => expect(mocks.finishLane).toHaveBeenCalledWith('p1', 'posthog'));
  });

  test('a lane whose final pull request the agent is building says so, links to its thread, and offers no finish', async () => {
    mocks.lanes = [
      {
        ...lane('p1', 'posthog'),
        resolvedFinishBranch: 'qa',
        finishState: 'resolving',
        finishThreadId: 't-finish',
      },
    ];
    await renderPane();
    expect(screen.getByTestId('factory-view-lane-sync-state-p1:posthog')).toHaveTextContent(
      'Building final PR',
    );
    expect(
      screen.getByTestId('factory-view-lane-finish-thread-p1:posthog').getAttribute('aria-label'),
    ).toContain('Open the thread building the final PR');
    expect(screen.queryByTestId('factory-view-lane-finish-action-p1:posthog')).toBeNull();
  });

  test('a lane whose final pull request needs a person shows why, and finishes again', async () => {
    mocks.lanes = [
      {
        ...lane('p1', 'posthog'),
        readyToFinish: true,
        finishState: 'needs_human',
        finishThreadId: 't-finish',
        finishError: 'The agent did not carry every commit in 3 attempts.',
      },
    ];
    await renderPane();
    expect(screen.getByTestId('factory-view-lane-sync-state-p1:posthog')).toHaveTextContent(
      'Final PR needs attention',
    );
    expect(screen.getByTestId('factory-view-lane-finish-error-p1:posthog')).toHaveTextContent(
      'in 3 attempts',
    );
    const again = screen.getByTestId('factory-view-lane-finish-action-p1:posthog');
    expect(again.getAttribute('aria-label')).toContain('Finish lane again');
    fireEvent.click(again);
    await waitFor(() => expect(mocks.finishLane).toHaveBeenCalledWith('p1', 'posthog'));
  });

  test('an active lane offers the pencil that edits its branches', async () => {
    mocks.lanes = [lane('p1', 'posthog')];
    await renderPane();
    expect(screen.getByTestId('factory-view-lane-edit-branches-p1:posthog')).toBeInTheDocument();
  });

  test('a lane with its final pull request open links to it, with no button to open another', async () => {
    mocks.lanes = [
      {
        ...lane('p1', 'posthog'),
        finishPrNumber: 2180,
        finishPrUrl: 'https://github.com/o/r/pull/2180',
      },
    ];
    await renderPane();
    expect(screen.getByTestId('factory-view-lane-finish-pr-p1:posthog-external')).toHaveAttribute(
      'href',
      'https://github.com/o/r/pull/2180',
    );
    // The app's PR chip, not a text link: it opens in funny's PR view.
    expect(screen.getByTestId('factory-view-lane-finish-pr-p1:posthog')).toHaveTextContent('#2180');
    expect(screen.queryByTestId('factory-view-lane-finish-action-p1:posthog')).toBeNull();
    // With the final pull request open, syncing the lane with its base serves nothing.
    expect(screen.queryByTestId('factory-view-lane-sync-action-p1:posthog')).toBeNull();
    expect(screen.queryByTestId('factory-view-lane-edit-branches-p1:posthog')).toBeNull();
  });

  test('a finished lane is listed last, with no actions', async () => {
    mocks.lanes = [{ ...lane('p1', 'old'), state: 'finished' }, lane('p1', 'auth')];
    await renderPane();
    const rows = screen.getAllByTestId(/^factory-view-lane-p1:/);
    expect(rows.map((r) => r.dataset.testid)).toEqual([
      'factory-view-lane-p1:auth',
      'factory-view-lane-p1:old',
    ]);
    expect(screen.queryByTestId('factory-view-lane-sync-action-p1:old')).toBeNull();
  });

  test('the list follows the project scope: a lane of a project out of scope is not shown', async () => {
    mocks.lanes = [lane('p1', 'auth'), lane('p2', 'posthog')];
    await renderPane('/factory?projects=p1');
    expect(screen.getByTestId('factory-view-lane-p1:auth')).toBeTruthy();
    expect(screen.queryByTestId('factory-view-lane-p2:posthog')).toBeNull();
  });
});

// openspec factory-delivery: Delivery holds a lane card with its merged runs.
describe('FactoryBoard Delivery', () => {
  const posthog = (over: Partial<FactoryQueueLane> = {}): FactoryQueueLane => ({
    projectId: 'p1',
    name: 'posthog',
    label: 'lane:posthog',
    branch: 'lane/posthog',
    branchUrl: null,
    repoUrl: null,
    resolvedBaseBranch: 'qa',
    resolvedFinishBranch: 'qa',
    baseBranch: null,
    finishBranch: null,
    state: 'active',
    ciWarning: null,
    syncState: 'idle',
    syncPrNumber: null,
    syncPrUrl: null,
    syncThreadId: null,
    syncAttempts: 0,
    syncError: null,
    lastSyncedAt: null,
    finishPrNumber: 2183,
    finishPrUrl: 'https://github.com/o/r/pull/2183',
    finishState: 'idle',
    finishThreadId: null,
    finishAnalysisThreadId: null,
    finishError: null,
    conflicts: null,
    conflictsNote: null,
    openRunCount: 0,
    mergedRunCount: 11,
    readyToFinish: false,
    finishUpToDate: false,
    delivery: 'changes_requested',
    finishReview: null,
    finishComments: { waiting: 0, followUps: [] },
    ...over,
  });
  const merged = Array.from({ length: 11 }, (_, i) =>
    queueRun(`m${i}`, 'merged', { lane: 'posthog', issueNumber: 2100 + i, completedAt: recent() }),
  );
  const renderWithLanes = (runs: FactoryQueueRun[], lanes: FactoryQueueLane[]) =>
    render(
      <MemoryRouter>
        <TooltipProvider delay={0}>
          <FactoryBoard
            runs={runs}
            lanes={lanes}
            projectNameById={new Map([['p1', 'funny']])}
            now={Date.now()}
            singleProjectId={null}
            onSelect={mocks.navigate}
          />
        </TooltipProvider>
      </MemoryRouter>,
    );

  beforeEach(() => mocks.finishLane.mockClear());

  test('a lane building its final PR links to the thread building it', () => {
    mocks.navigate.mockClear();
    renderWithLanes(merged, [
      posthog({ delivery: 'building', finishState: 'resolving', finishThreadId: 'fin-1' }),
    ]);
    const card = screen.getByTestId('factory-lane-delivery-posthog');
    fireEvent.click(within(card).getByTestId('factory-lane-delivery-posthog-finish-thread'));
    expect(mocks.navigate).toHaveBeenCalledWith(expect.stringContaining('/threads/fin-1'));
  });

  test('a lane whose final PR is being analysed links to the analysis thread', () => {
    mocks.navigate.mockClear();
    renderWithLanes(merged, [
      posthog({ delivery: 'open', finishPrNumber: 91, finishAnalysisThreadId: 'an-1' }),
    ]);
    const card = screen.getByTestId('factory-lane-delivery-posthog');
    fireEvent.click(within(card).getByTestId('factory-lane-delivery-posthog-analysis-thread'));
    expect(mocks.navigate).toHaveBeenCalledWith(expect.stringContaining('/threads/an-1'));
  });

  test('a lane with no agent at work shows no thread link', () => {
    renderWithLanes(merged, [posthog()]);
    const card = screen.getByTestId('factory-lane-delivery-posthog');
    expect(within(card).queryByTestId('factory-lane-delivery-posthog-finish-thread')).toBeNull();
    expect(within(card).queryByTestId('factory-lane-delivery-posthog-sync-thread')).toBeNull();
    expect(within(card).queryByTestId('factory-lane-delivery-posthog-analysis-thread')).toBeNull();
  });

  test('the #2183 case: one lane card with 11 merged runs, none in Done, counted once', () => {
    const ready = queueRun('ready', 'waiting_human', { prUrl: 'u', delivery: true });
    renderWithLanes([...merged, ready], [posthog()]);
    const column = screen.getByTestId('factory-board-column-delivery');
    const card = within(column).getByTestId('factory-lane-delivery-posthog');
    expect(within(card).getByTestId('factory-lane-delivery-posthog-stage')).toHaveTextContent(
      'Changes requested',
    );
    expect(within(card).getByTestId('factory-lane-delivery-posthog-counts')).toHaveTextContent(
      '11 merged · 0 open',
    );
    // Collapsed by default: the runs are in the fold, not drawn.
    expect(within(column).queryByTestId('factory-board-card-m0')).toBeNull();
    expect(within(column).getByTestId('factory-board-card-ready')).toBeTruthy();
    expect(within(column).getByText('(2)')).toBeTruthy();
    const done = screen.getByTestId('factory-board-column-done');
    expect(within(done).queryByTestId(/^factory-board-card-m\d+$/)).toBeNull();

    fireEvent.click(within(card).getByTestId('factory-lane-delivery-posthog-toggle'));
    expect(within(card).getAllByTestId(/^factory-board-card-m\d+$/)).toHaveLength(11);
  });

  test('the card says how many comments wait and which follow-up issues fix them', () => {
    renderWithLanes(merged, [posthog({ finishComments: { waiting: 1, followUps: [3001, 3002] } })]);
    expect(screen.getByTestId('factory-lane-delivery-posthog-comments')).toHaveTextContent(
      '1 comments waiting · Fixing in #3001, #3002',
    );
  });

  test('with its finish pull request open the card offers to update it', async () => {
    renderWithLanes(merged, [posthog()]);
    const button = screen.getByTestId('factory-lane-delivery-finish-posthog');
    expect(button).toHaveTextContent('Update pull request');
    fireEvent.click(button);
    expect(mocks.finishLane).toHaveBeenCalledWith('p1', 'posthog');
    // The button is off while the request runs, and on again once it is answered.
    expect(button).toBeDisabled();
    await waitFor(() => expect(button).toBeEnabled());
  });

  test("the card's lanes button opens the lanes popup", () => {
    renderWithLanes(merged, [posthog()]);
    fireEvent.click(screen.getByTestId('factory-lane-delivery-posthog-open-lanes'));
    expect(useFactoryViewStore.getState().lanesOpen).toBe(true);
    useFactoryViewStore.getState().setLanesOpen(false);
  });

  test('a finish pull request already built after the last merged run offers no update', () => {
    renderWithLanes(merged, [posthog({ finishUpToDate: true })]);
    expect(screen.getByTestId('factory-lane-delivery-posthog')).toBeTruthy();
    expect(screen.queryByTestId('factory-lane-delivery-finish-posthog')).toBeNull();
  });

  test('a lane collecting runs offers "Finish lane"', () => {
    renderWithLanes(merged, [
      posthog({
        finishPrNumber: null,
        finishPrUrl: null,
        readyToFinish: true,
        delivery: 'collecting',
      }),
    ]);
    expect(screen.getByTestId('factory-lane-delivery-finish-posthog')).toHaveTextContent(
      'Finish lane',
    );
  });

  test('no finish while a run of the lane is open, as in the lanes list', () => {
    renderWithLanes(merged, [posthog({ openRunCount: 1 })]);
    expect(screen.getByTestId('factory-lane-delivery-posthog')).toBeTruthy();
    expect(screen.queryByTestId('factory-lane-delivery-finish-posthog')).toBeNull();
  });

  test('a finished lane has no card and its runs are Done', () => {
    renderWithLanes(merged, [posthog({ state: 'finished', delivery: null })]);
    expect(screen.queryByTestId('factory-lane-delivery-posthog')).toBeNull();
    const done = screen.getByTestId('factory-board-column-done');
    expect(within(done).getAllByTestId(/^factory-board-card-m\d+$/)).toHaveLength(11);
  });
});

// Issue #618: the card shows where the run's change goes, and a problem with it.
describe('branch flow', () => {
  test('a card shows `base ← head` with its pull request base, and no problem', () => {
    renderBoard([
      queueRun('ok', 'pr_open', {
        issueNumber: 591,
        baseBranch: 'master',
        prBase: 'master',
        prUrl: 'https://github.com/acme/app/pull/606',
      }),
    ]);
    const flow = screen.getByTestId('factory-board-branch-flow-ok');
    expect(flow.getAttribute('data-problem')).toBeNull();
    expect(screen.getByTestId('factory-board-branch-flow-base-ok').textContent).toBe('master');
    expect(screen.getByTestId('factory-board-branch-flow-head-ok').textContent).toBe(
      'factory/issue-591-ok',
    );
  });

  test('a pull request that merges elsewhere is highlighted, and its tooltip says where', async () => {
    renderBoard([
      queueRun('off', 'pr_open', {
        baseBranch: 'qa',
        prBase: 'master',
        prUrl: 'https://github.com/acme/app/pull/601',
      }),
    ]);
    const flow = screen.getByTestId('factory-board-branch-flow-off');
    expect(flow.getAttribute('data-problem')).toBe('pr-base-mismatch');
    expect(flow.className).toContain('ring-status-warning');
    // The base shown is the pull request's, where the change would really go.
    expect(screen.getByTestId('factory-board-branch-flow-base-off').textContent).toBe('master');
    openTooltip(flow);
    const problems = await screen.findAllByTestId('factory-board-branch-flow-problem-off');
    expect(problems[0]!.textContent).toBe(
      "The pull request merges into master, not the run's base qa",
    );
  });

  test('a run parked on a base that no longer exists shows the chip as a danger', async () => {
    renderBoard([
      queueRun('gone', 'waiting_human', {
        baseBranch: 'release/old',
        failureReason: 'base branch `release/old` no longer exists on GitHub',
      }),
    ]);
    const flow = screen.getByTestId('factory-board-branch-flow-gone');
    expect(flow.getAttribute('data-problem')).toBe('base-missing');
    expect(flow.className).toContain('ring-status-error');
    openTooltip(flow);
    const problems = await screen.findAllByTestId('factory-board-branch-flow-problem-gone');
    expect(problems[0]!.textContent).toBe('base branch `release/old` no longer exists on GitHub');
  });

  test('a run not admitted yet has no branch flow', () => {
    renderBoard([queueRun('new', 'requested', { baseBranch: null })]);
    expect(screen.queryByTestId('factory-board-branch-flow-new')).toBeNull();
  });
});

describe('factory board renders', () => {
  test('a new minute or a poll with the same runs does not render the cards again', () => {
    const start = Date.parse('2026-12-15T10:00:00Z');
    const runs = [
      buildFactoryRun({
        id: 'r1',
        state: 'working',
        currentStep: 'implement',
        startedAt: new Date(start - 120_000).toISOString(),
        completedAt: null,
      }),
      buildFactoryRun({
        id: 'r2',
        state: 'queued',
        startedAt: new Date(start - 120_000).toISOString(),
        completedAt: null,
      }),
    ].map((run) => ({ ...run, projectId: 'p1' }));
    const names = new Map([['p1', 'funny']]);
    const board = (shown: FactoryQueueRun[], now: number) => (
      <MemoryRouter>
        <TooltipProvider delay={0}>
          <FactoryPhasesBoard
            runs={shown}
            projectNameById={names}
            now={now}
            onSelect={mocks.navigate}
          />
        </TooltipProvider>
      </MemoryRouter>
    );
    const { rerender } = render(board(runs, start));
    const card = screen.getByTestId('factory-board-card-r2');
    const before = card.textContent;

    mocks.threadReads = 0;
    // Three days later: the time label changes, the card around it is not rendered again.
    rerender(board(runs, start + 3 * 86_400_000));
    expect(card.textContent).not.toBe(before);
    // A poll that brought the same runs in a new list.
    rerender(board([...runs], start + 3 * 86_400_000));
    expect(mocks.threadReads).toBe(0);
  });
});
