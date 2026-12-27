/**
 * What a member sees of the regression proof gate (change
 * factory-quality-gates): the proof on a run's thread, the "no change"
 * outcome, and the "not configured" blocker on a queued issue.
 */
import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { Thread } from '@funny/shared';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import { MemoryRouter } from 'react-router-dom';

import { TooltipProvider } from '@/components/ui/tooltip';
import { buildFactoryRun } from '@/data/factory/testing';
import type { FactoryQueueRun, FactoryRegressionProof, FactoryRun } from '@/lib/api/factory';

const mocks = ((): {
  run: FactoryRun | null;
  laterRun: FactoryRun | null;
  queue: FactoryQueueRun[];
  thread: Pick<Thread, 'id' | 'projectId' | 'source'> | undefined;
} => ({
  run: null,
  laterRun: null,
  queue: [],
  thread: { id: 't1', projectId: 'p1', source: 'factory' },
}))();

mock.module('@/data/factory/hooks', () => ({
  useFactoryRunForThread: () => mocks.run,
  useLaterRunOfIssue: () => mocks.laterRun,
  useFactoryQueueRuns: () => mocks.queue,
  useFactoryQueueLanes: () => [],
  useActiveFactoryRunForThread: () => null,
  useFactorySettings: () => null,
}));
mock.module('@/lib/thread-selectors', () => ({ useThreadById: () => mocks.thread }));
mock.module('@/data/projects/hooks', () => ({
  useCanSteerProject: () => true,
  useProjectGitHubRepoUrl: () => undefined,
  useProjects: () => [{ id: 'p1', name: 'funny' }],
}));
mock.module('@/data/factory/actions', () => ({
  approveFactoryMerge: () => okAsync(null),
  setFactoryRunChangeKind: () => ({ orTee: () => undefined }),
  setFactoryRunLintCleanup: () => ({ orTee: () => undefined }),
  markFactoryRunDone: () => ({ orTee: () => undefined }),
  controlFactoryRun: () => okAsync(null),
}));
mock.module('@/hooks/use-stable-navigate', () => ({ useStableNavigate: () => vi.fn() }));
mock.module('@/hooks/use-minute-tick', () => ({ useMinuteTick: () => Date.now() }));
mock.module('@/lib/toast-error', () => ({ toastError: vi.fn() }));
mock.module('react-i18next', () => ({
  useTranslation: () => ({
    // `t(key, fallback, vars)` or `t(key, options)`, as the components call it.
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

import { FactoryQueueView } from '@/components/FactoryQueueView';
import { FactoryRunFailureCard } from '@/components/thread/FactoryRunFailureCard';
import { FactoryRunProofCard } from '@/components/thread/FactoryRunProofCard';

const proofOf = (over: Partial<FactoryRegressionProof>): FactoryRegressionProof => ({
  headSha: 'ea34890565ebb3a1de8c350b5dbc24c6ab3ee9c6',
  verdict: 'pass',
  files: ['packages/client/src/__tests__/components/PromptInput.test.tsx'],
  commands: ["bun test --parallel 'src/__tests__/components/PromptInput.test.tsx'"],
  baseSha: 'fcdad992bf83ff60cb62bfafae49a00758765448',
  outputTail: '(fail) keeps image attachments per thread\n 27 pass\n 1 fail',
  ranAt: '2026-11-22T10:00:00.000Z',
  ...over,
});

const runOf = (over: Partial<FactoryRun> = {}): FactoryRun =>
  buildFactoryRun({
    id: 'r1',
    issueNumber: 209,
    state: 'waiting_ci',
    threadIds: ['t1'],
    flowSteps: ['implement', 'pull-request', 'regression-proof', 'ci', 'merge'],
    ...over,
  });

beforeEach(() => {
  mocks.run = runOf();
  mocks.laterRun = null;
  mocks.queue = [];
  mocks.thread = { id: 't1', projectId: 'p1', source: 'factory' };
});

describe('FactoryRunProofCard', () => {
  test('a pass shows the commit, the tests, and the failure without the fix as evidence', () => {
    mocks.run = runOf({ regressionProof: proofOf({}) });
    render(<FactoryRunProofCard threadId="t1" />);
    const card = screen.getByTestId('factory-run-proof-card');
    expect(screen.getByTestId('factory-run-proof-verdict')).toHaveTextContent('Passed');
    expect(card).toHaveTextContent('ea34890');
    expect(screen.getByTestId('factory-run-proof-summary')).toHaveTextContent(
      'fail without the fix',
    );
    expect(screen.getByTestId('factory-run-proof-files')).toHaveTextContent('PromptInput.test.tsx');

    fireEvent.click(screen.getByTestId('factory-run-proof-details-toggle'));
    expect(screen.getByTestId('factory-run-proof-command')).toHaveTextContent(
      'bun test --parallel',
    );
    expect(screen.getByTestId('factory-run-proof-output')).toHaveTextContent(
      '(fail) keeps image attachments per thread',
    );
  });

  test('a proof of tests alone names its kind and does not claim that they catch a bug', () => {
    mocks.run = runOf({ regressionProof: proofOf({ kind: 'tests', outputTail: ' 27 pass' }) });
    render(<FactoryRunProofCard threadId="t1" />);
    expect(screen.getByTestId('factory-run-proof-kind')).toHaveTextContent('Tests only');
    expect(screen.getByTestId('factory-run-proof-summary')).toHaveTextContent(
      'does not show that they catch a bug',
    );
    fireEvent.click(screen.getByTestId('factory-run-proof-details-toggle'));
    expect(screen.getByTestId('factory-run-proof-card')).not.toHaveTextContent('without the fix');
  });

  test('a fail shows its finding and the failing output', () => {
    mocks.run = runOf({
      regressionProof: proofOf({
        verdict: 'fail',
        finding: 'The tests pass on the base commit: they do not catch the bug',
        outputTail: ' 28 pass\n 0 fail',
      }),
    });
    render(<FactoryRunProofCard threadId="t1" />);
    expect(screen.getByTestId('factory-run-proof-verdict')).toHaveTextContent('Failed');
    expect(screen.getByTestId('factory-run-proof-finding')).toHaveTextContent(
      'they do not catch the bug',
    );
    expect(screen.queryByTestId('factory-run-proof-summary')).toBeNull();
    fireEvent.click(screen.getByTestId('factory-run-proof-details-toggle'));
    expect(screen.getByTestId('factory-run-proof-output')).toHaveTextContent('28 pass');
  });

  test('a failed proof of a stopped run says the issue was sent again, and what came of it', () => {
    const failed = proofOf({ verdict: 'fail', finding: 'Tests fail on the head commit' });
    mocks.run = runOf({ issueNumber: 434, state: 'stopped', regressionProof: failed });
    mocks.laterRun = runOf({
      id: 'r2',
      issueNumber: 434,
      state: 'merged',
      prUrl: 'https://github.com/ironmussa/funny/pull/443',
    });
    render(<FactoryRunProofCard threadId="t1" />);
    expect(screen.getByTestId('factory-run-proof-later-run')).toHaveTextContent(
      'Issue #434 was sent again as a later run: Merged',
    );
    const pr = screen.getByTestId('factory-run-proof-later-run-pr');
    expect(pr).toHaveTextContent('#443');
    expect(screen.getByTestId('factory-run-proof-later-run-pr-external')).toHaveAttribute(
      'href',
      'https://github.com/ironmussa/funny/pull/443',
    );
  });

  test('no later-run note while the run is still going, or when none came after it', () => {
    mocks.run = runOf({ state: 'waiting_ci', regressionProof: proofOf({ verdict: 'fail' }) });
    mocks.laterRun = runOf({ id: 'r2', state: 'merged' });
    const { rerender } = render(<FactoryRunProofCard threadId="t1" />);
    expect(screen.queryByTestId('factory-run-proof-later-run')).toBeNull();

    mocks.run = runOf({ state: 'stopped', regressionProof: proofOf({ verdict: 'fail' }) });
    mocks.laterRun = null;
    rerender(<FactoryRunProofCard threadId="t1" />);
    expect(screen.getByTestId('factory-run-proof-card')).toBeInTheDocument();
    expect(screen.queryByTestId('factory-run-proof-later-run')).toBeNull();
  });

  test('a skipped proof says why, with no tests or output to show', () => {
    mocks.run = runOf({
      regressionProof: proofOf({
        verdict: 'skipped',
        finding: 'No test files changed',
        files: [],
        commands: [],
        outputTail: '',
      }),
    });
    render(<FactoryRunProofCard threadId="t1" />);
    expect(screen.getByTestId('factory-run-proof-verdict')).toHaveTextContent('Skipped');
    expect(screen.getByTestId('factory-run-proof-finding')).toHaveTextContent(
      'No test files changed',
    );
    expect(screen.queryByTestId('factory-run-proof-files')).toBeNull();
    expect(screen.queryByTestId('factory-run-proof-details-toggle')).toBeNull();
  });

  test('nothing before a proof ran, or for a thread that is not a factory run', () => {
    const { rerender } = render(<FactoryRunProofCard threadId="t1" />);
    expect(screen.queryByTestId('factory-run-proof-card')).toBeNull();

    mocks.run = runOf({ regressionProof: proofOf({}) });
    mocks.thread = { id: 't1', projectId: 'p1', source: 'web' };
    rerender(<FactoryRunProofCard threadId="t1" />);
    expect(screen.queryByTestId('factory-run-proof-card')).toBeNull();
  });
});

describe('the "no change" outcome', () => {
  test('a run that ended with no change is not an error: it points to the explanation on the issue', () => {
    mocks.run = runOf({ state: 'no_change', currentStep: 'pull-request', failureReason: null });
    render(<FactoryRunFailureCard threadId="t1" agentRunning={false} />);
    const card = screen.getByTestId('factory-run-no-change-card');
    expect(card).toHaveTextContent('The agent made no change');
    expect(card).toHaveTextContent('posted on issue #209');
    expect(card).toHaveTextContent('marked for triage');
    expect(screen.queryByTestId('factory-run-failure-card')).toBeNull();
    // The member may disagree with the agent.
    expect(screen.getByTestId('factory-run-failure-retry')).toBeInTheDocument();
  });

  test('a run that committed nothing but left unsaved work says the checkout was kept', () => {
    mocks.run = runOf({
      state: 'waiting_human',
      currentStep: 'pull-request',
      failureReason: 'no change',
    });
    render(<FactoryRunFailureCard threadId="t1" agentRunning={false} />);
    const card = screen.getByTestId('factory-run-no-change-card');
    // Its changes are listed above the card: the title must not say there were none (#619).
    expect(card).toHaveTextContent('The agent did not commit its changes');
    expect(card).not.toHaveTextContent('The agent made no change');
    expect(card).toHaveTextContent('left unsaved work in its checkout');
    expect(screen.queryByTestId('factory-run-failure-card')).toBeNull();
    expect(screen.getByTestId('factory-run-failure-retry')).toBeInTheDocument();
  });
});

describe('the "regression proof not configured" blocker', () => {
  test('a queued issue whose flow has no proof rules says so in the factory view', async () => {
    mocks.queue = [
      {
        ...runOf({
          id: 'r2',
          issueNumber: 12,
          state: 'requested',
          threadIds: [],
          queueOrder: 1,
          waitReason: { kind: 'proof-not-configured', blockers: [] },
        }),
        projectId: 'p1',
      },
    ];
    // The view's search bar and status pins carry tooltips.
    await act(async () => {
      render(
        <MemoryRouter>
          <TooltipProvider>
            <FactoryQueueView />
          </TooltipProvider>
        </MemoryRouter>,
      );
    });
    expect(screen.getByTestId('factory-view-run-r2')).toHaveTextContent(
      'Regression proof not configured',
    );
  });
});
