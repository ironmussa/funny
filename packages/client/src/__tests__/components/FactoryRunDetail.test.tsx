/**
 * A factory run's detail panel (openspec factory-run-detail): its sections,
 * the thread links, and the `run` search parameter that opens it.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type {
  FactoryIncident,
  FactoryReviewVerdict,
  FactoryRun,
} from '@funny/shared/contracts/factory';
import type { FactoryGateAnswer } from '@funny/shared/contracts/factory-gates';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';
import { useEffect } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';

import { TooltipProvider } from '@/components/ui/tooltip';
import { buildFactoryRun, buildFactorySpec } from '@/data/factory/testing';
import type { FactoryQueueRun } from '@/lib/api/factory';

const mocks = ((): {
  queue: FactoryQueueRun[] | undefined;
  navigate: ReturnType<typeof vi.fn>;
  incidents: Record<string, FactoryIncident>;
  threads: Record<string, { id: string; title: string }>;
  approveSpec: ReturnType<typeof vi.fn>;
  gates: FactoryGateAnswer[];
  detail: FactoryRun | undefined;
  answerGate: ReturnType<typeof vi.fn>;
  toastSuccess: ReturnType<typeof vi.fn>;
  toastError: ReturnType<typeof vi.fn>;
} => ({
  queue: [],
  navigate: vi.fn(),
  incidents: {},
  threads: {},
  approveSpec: vi.fn(),
  gates: [],
  detail: undefined,
  answerGate: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))();

mock.module('@/components/thread/MessageContent', () => ({
  MessageContent: ({ content }: { content: string }) => <div>{content}</div>,
}));
mock.module('@/data/factory/hooks', () => ({
  useStoredFactoryReview: () => undefined,
  useFactoryQueueRuns: () => mocks.queue,
  useFactoryQueueLanes: () => [],
  useFactoryRunGates: () => mocks.gates,
  useFactoryRunDetail: () => mocks.detail,
  useFactorySettings: (projectId: string) =>
    mocks.incidents[projectId] ? { incident: mocks.incidents[projectId] } : null,
}));
mock.module('@/lib/thread-selectors', () => ({
  useThreadById: (id?: string) => (id ? mocks.threads[id] : undefined),
}));
mock.module('@/data/projects/hooks', () => ({
  useCanSteerProject: () => true,
  useProjectGitHubRepoUrl: () => undefined,
  useProjectById: () => undefined,
  useProjects: () => [{ id: 'p1', name: 'funny' }],
}));
mock.module('@/data/factory/actions', () => ({
  approveFactoryMerge: () => okAsync(null),
  setFactoryRunChangeKind: () => ({ orTee: () => undefined }),
  setFactoryRunLintCleanup: () => ({ orTee: () => undefined }),
  markFactoryRunDone: () => ({ orTee: () => undefined }),
  controlFactoryRun: () => okAsync(null),
  closeFactoryIncident: () => okAsync(null),
  approveFactorySpec: (...args: unknown[]) => {
    mocks.approveSpec(...args);
    return okAsync(null);
  },
  reopenFactorySpec: () => okAsync(null),
  answerFactoryGate: (...args: unknown[]) => mocks.answerGate(...args),
}));
mock.module('@/components/ui/toast', () => ({
  toast: { success: (...args: unknown[]) => mocks.toastSuccess(...args), error: vi.fn() },
}));
mock.module('@/hooks/use-stable-navigate', () => ({ useStableNavigate: () => mocks.navigate }));
mock.module('@/hooks/use-minute-tick', () => ({ useMinuteTick: () => Date.now() }));
mock.module('@/lib/toast-error', () => ({
  toastError: (...args: unknown[]) => mocks.toastError(...args),
}));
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

import { FactoryRunDetail } from '@/components/factory-board/run-detail/FactoryRunDetail';
import { factoryIssuePath } from '@/components/factory-board/use-selected-factory-run';
import { FactoryQueueView } from '@/components/FactoryQueueView';
import { useGitHubItemViewerStore } from '@/stores/github-item-viewer-store';

// `over` goes into the build, so the run's reason and controls follow what it sets.
const queueRun = ({ projectId = 'p1', ...over }: Partial<FactoryQueueRun>): FactoryQueueRun => ({
  ...buildFactoryRun({ completedAt: null, admittedAt: new Date().toISOString(), ...over }),
  projectId,
});

const verdict = (sha: string, pass: boolean, threadId: string): FactoryReviewVerdict => ({
  sha,
  verdict: pass ? 'pass' : 'fail',
  findings: pass ? [] : [{ severity: 'high', title: 'Null deref', path: 'src/a.ts', line: 12 }],
  reviewedAt: new Date().toISOString(),
  threadId,
});

const renderBody = (run: FactoryQueueRun) =>
  render(
    <TooltipProvider>
      <FactoryRunDetail run={run} projectName="funny" onClose={vi.fn()} />
    </TooltipProvider>,
  );

let location = '';
function LocationProbe() {
  const current = useLocation();
  useEffect(() => {
    location = `${current.pathname}${current.search}`;
  }, [current]);
  return null;
}
/** Renders, then lets the async layout updates (scroll areas, popovers) settle inside act. */
const renderView = async (url: string) => {
  const view = render(
    <MemoryRouter initialEntries={[url]}>
      <TooltipProvider>
        <FactoryQueueView />
        <LocationProbe />
      </TooltipProvider>
    </MemoryRouter>,
  );
  await act(async () => {});
  return view;
};

beforeEach(() => {
  mocks.queue = [];
  mocks.navigate = vi.fn();
  mocks.incidents = {};
  mocks.gates = [];
  mocks.detail = undefined;
  mocks.answerGate = vi.fn();
  mocks.toastSuccess = vi.fn();
  mocks.toastError = vi.fn();
  location = '';
});

describe('answering a gate', () => {
  const openGate: FactoryGateAnswer = {
    id: 'g1',
    runId: 'r1',
    stepId: 'approve',
    visit: '1',
    message: 'Ship it?',
    state: 'open',
    headSha: null,
    answeredBy: null,
    comment: null,
    openedAt: new Date().toISOString(),
    expiresAt: null,
    answeredAt: null,
  };

  test('says so when the answer is recorded', async () => {
    mocks.gates = [openGate];
    mocks.answerGate.mockReturnValue(okAsync({ ...openGate, state: 'approved' }));
    renderBody(queueRun({ state: 'merging' }));
    fireEvent.click(screen.getByTestId('factory-gate-approve'));
    await act(async () => {});
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Gate approved');
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  test('shows why when the server refuses the answer', async () => {
    mocks.gates = [openGate];
    mocks.answerGate.mockReturnValue(
      errAsync({ type: 'CONFLICT', message: 'Gate already answered' }),
    );
    renderBody(queueRun({ state: 'merging' }));
    fireEvent.click(screen.getByTestId('factory-gate-reject'));
    await act(async () => {});
    expect(mocks.toastError).toHaveBeenCalled();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });
});

// Issue #798.
describe('blockers named only in the text', () => {
  const notice = () => screen.queryByTestId('factory-run-detail-unlinked-blockers');

  test.each(['requested', 'working'] as const)('are shown on a %s run', (state) => {
    renderBody(queueRun({ state, unlinkedBlockers: { named: [4, 5, 6], unlinked: [5, 6] } }));
    expect(notice()).toHaveTextContent('#5, #6');
    expect(notice()).toHaveTextContent('named in the text');
    expect(notice()).toHaveTextContent('not linked');
    expect(notice()).not.toHaveTextContent('#4');
  });

  test('nothing is shown when there is nothing to name, or an older server does not say', () => {
    for (const unlinkedBlockers of [undefined, null, { named: [4], unlinked: [] }]) {
      const { unmount } = renderBody(queueRun({ state: 'requested', unlinkedBlockers }));
      expect(notice()).toBeNull();
      unmount();
    }
  });
});

// Openspec factory-change-kinds, D5.
describe('the kind of change', () => {
  const triage = {
    decision: 'ready' as const,
    at: '2026-12-25T00:00:00.000Z',
    contract: {
      acceptanceCriteria: ['no flake'],
      likelyPaths: [],
      riskHints: [],
      changeKind: 'tests' as const,
    },
  };

  test("shows triage's kind, and a member's in its place", () => {
    const { unmount } = renderBody(queueRun({ state: 'waiting_ci', triage }));
    expect(screen.getByTestId('factory-run-detail-change-kind-select')).toHaveTextContent(
      'Tests only',
    );
    expect(screen.getByTestId('factory-run-detail-change-kind-source')).toHaveTextContent(
      'Named by triage',
    );
    unmount();

    renderBody(
      queueRun({
        state: 'waiting_ci',
        triage,
        changeKind: { kind: 'cleanup', userId: 'alice', at: triage.at },
      }),
    );
    expect(screen.getByTestId('factory-run-detail-change-kind-select')).toHaveTextContent(
      'Cleanup',
    );
    expect(screen.getByTestId('factory-run-detail-change-kind-source')).toHaveTextContent(
      'Set by a member',
    );
  });

  test('can be set when triage gave no usable answer', () => {
    renderBody(queueRun({ state: 'waiting_ci', triage: { decision: 'none', at: triage.at } }));
    expect(screen.getByTestId('factory-run-detail-change-kind-select')).toHaveTextContent(
      'Behavior',
    );
  });

  test('cannot be changed while the run merges or after it ended', () => {
    for (const state of ['merging', 'merged'] as const) {
      const { unmount } = renderBody(queueRun({ state, triage }));
      expect(screen.getByTestId('factory-run-detail-change-kind')).toHaveTextContent('Tests only');
      expect(screen.queryByTestId('factory-run-detail-change-kind-select')).toBeNull();
      unmount();
    }
  });
});

describe('the panel content', () => {
  test('two review rounds, oldest first, each with its reviewer thread', () => {
    renderBody(
      queueRun({
        state: 'merging',
        reviews: [verdict('aaa1111ff', false, 't-rev-1'), verdict('bbb2222ff', true, 't-rev-2')],
      }),
    );
    const first = screen.getByTestId('factory-run-detail-review-0');
    expect(first).toHaveTextContent('aaa1111');
    expect(first).toHaveTextContent('reviewAnswer.failed');
    expect(first).toHaveTextContent('high');
    expect(first).toHaveTextContent('Null deref');
    fireEvent.click(within(first).getByTestId('review-answer-finding-0'));
    expect(first).toHaveTextContent('src/a.ts:12');
    expect(screen.getByTestId('factory-run-detail-review-1')).toHaveTextContent('bbb2222');
    fireEvent.click(screen.getByTestId('factory-run-detail-review-thread-1'));
    expect(mocks.navigate).toHaveBeenCalledWith(expect.stringContaining('t-rev-2'));
  });

  test("triage's contract is read from the full run: the listed one has no text", () => {
    const at = new Date().toISOString();
    const contract = { acceptanceCriteria: [], likelyPaths: [], riskHints: [] };
    const listed = queueRun({
      state: 'working',
      triage: { decision: 'ready', at, contract },
    });
    mocks.detail = {
      ...listed,
      triage: {
        decision: 'ready',
        at,
        contract: { ...contract, acceptanceCriteria: ['The page loads'] },
      },
    };
    renderBody(listed);
    expect(screen.getByTestId('factory-answer-triage')).toHaveTextContent('The page loads');
  });

  test('triage asked on the issue: the questions and the triage thread', () => {
    renderBody(
      queueRun({
        state: 'needs_info',
        triage: {
          decision: 'needs_info',
          at: new Date().toISOString(),
          threadId: 't-tri',
          items: ['Which page?', 'Which browser?'],
        },
      }),
    );
    // The same card its thread shows.
    const card = screen.getByTestId('factory-answer-triage');
    expect(card).toHaveTextContent('factoryAnswer.triage.needs_info');
    expect(card).toHaveTextContent('- Which page? - Which browser?');
    expect(screen.getByTestId('factory-run-detail-triage-thread')).toBeTruthy();
    expect(screen.getByTestId('factory-run-detail-outcome')).toHaveTextContent(
      'Triage asked 2 questions',
    );
  });

  test('a run without an issue: its schedule, its inputs, and no triage, proof or reviews', () => {
    renderBody(
      queueRun({
        state: 'working',
        issueNumber: null,
        source: 'schedule',
        triggerName: 'Nightly audit',
        flowName: 'audit',
        inputs: { scope: 'auth', depth: 'deep' },
        // Stale fields an issue run would show: they are not rendered here.
        reviews: [verdict('aaa1111ff', true, 't-rev-1')],
        triage: { decision: 'ready', at: new Date().toISOString() },
      }),
    );
    expect(screen.getByTestId('factory-run-detail-ref').textContent).toBe('Nightly audit');
    expect(screen.getByTestId('factory-run-detail-title').textContent).toBe(
      'Nightly audit · audit',
    );
    expect(screen.getByTestId('factory-run-detail-input-scope')).toHaveTextContent('auth');
    expect(screen.getByTestId('factory-run-detail-input-depth')).toHaveTextContent('deep');
    for (const section of ['triage', 'reviews']) {
      expect(screen.queryByTestId(`factory-run-detail-${section}`)).toBeNull();
    }
  });

  test('an issue run lists no inputs', () => {
    renderBody(queueRun({ state: 'working' }));
    expect(screen.queryByTestId('factory-run-detail-inputs')).toBeNull();
    expect(screen.getByTestId('factory-run-detail-ref').textContent).toBe('#1');
  });

  // openspec factory-merge-fewer-bounces: "The run panel shows what changed since an approval".
  test('a run held again shows what changed since the approved commit, above its risk', () => {
    const held = {
      state: 'waiting_human' as const,
      failureReason: 'high risk',
      prUrl: 'https://github.com/o/r/pull/9',
      risk: { headSha: 'b'.repeat(40), level: 'high' as const, reasons: ['size'], paths: [] },
    };
    renderBody(
      queueRun({
        ...held,
        mergeApproval: {
          sha: 'a'.repeat(40),
          userId: 'u1',
          at: '2026-11-24T10:00:00.000Z',
          gap: {
            to: 'b'.repeat(40),
            at: '2026-11-24T11:00:00.000Z',
            lines: 8,
            files: ['src/new.ts'],
            moreFiles: 0,
            newFiles: ['src/new.ts'],
            newRiskKeys: ['ci'],
            reason: 'the change now touches src/new.ts, which the approved commit did not',
          },
        },
      }),
    );
    const gap = screen.getByTestId('factory-run-detail-approval-gap');
    expect(gap.textContent).toContain('You approved aaaaaaa');
    expect(gap.textContent).toContain('8 lines of the change differ');
    expect(gap.textContent).toContain('src/new.tsnot in the approved change');
    expect(screen.getByTestId('factory-run-detail-approval-gap-risks').textContent).toContain('ci');
    const risk = screen.getByTestId('factory-run-detail-risk');
    expect(gap.compareDocumentPosition(risk) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // openspec factory-approval-follows-base-code: a file the base brought is not flagged as new.
  test('a file the base brought is told apart from one outside the approved change', () => {
    renderBody(
      queueRun({
        state: 'waiting_human',
        failureReason: 'high risk',
        risk: { headSha: 'b'.repeat(40), level: 'high', reasons: ['size'], paths: [] },
        mergeApproval: {
          sha: 'a'.repeat(40),
          userId: 'u1',
          at: '2026-11-24T10:00:00.000Z',
          gap: {
            to: 'b'.repeat(40),
            at: '2026-11-24T11:00:00.000Z',
            lines: 120,
            files: ['src/fixed.ts', 'src/new.ts'],
            moreFiles: 0,
            newFiles: ['src/fixed.ts', 'src/new.ts'],
            baseFiles: ['src/fixed.ts'],
            newRiskKeys: [],
            reason: 'the change differs from the approved commit by 120 lines',
          },
        },
      }),
    );
    const files = screen.getByTestId('factory-run-detail-approval-gap-files').textContent;
    expect(files).toContain('src/fixed.tscode the base brought');
    expect(files).toContain('src/new.tsnot in the approved change');
  });

  test('a first hold shows its risk and no difference', () => {
    renderBody(
      queueRun({
        state: 'waiting_human',
        failureReason: 'high risk',
        risk: { headSha: 'b'.repeat(40), level: 'high', reasons: ['size'], paths: [] },
      }),
    );
    expect(screen.getByTestId('factory-run-detail-risk')).toBeTruthy();
    expect(screen.queryByTestId('factory-run-detail-approval-gap')).toBeNull();
  });

  // openspec factory-approval-survives-integration, 5.2.
  test('a merge approval shows the commit a member approved and where it moved', () => {
    renderBody(
      queueRun({
        state: 'merging',
        mergeApproval: {
          sha: 'c'.repeat(40),
          userId: 'u1',
          at: '2026-11-24T10:00:00.000Z',
          carriedFrom: 'a'.repeat(40),
          moves: [
            {
              to: 'b'.repeat(40),
              at: '2026-11-24T11:00:00.000Z',
              kind: 'same',
              lines: 0,
              files: [],
            },
            {
              to: 'c'.repeat(40),
              at: '2026-11-24T12:00:00.000Z',
              kind: 'adjustment',
              lines: 7,
              files: ['src/a.ts', 'src/b.ts'],
            },
          ],
        },
      }),
    );
    const approval = screen.getByTestId('factory-run-detail-approval');
    expect(approval.textContent).toContain('Merge approved at aaaaaaa');
    expect(screen.getByTestId('factory-run-detail-approval-move-0').textContent).toBe(
      'moved to bbbbbbb · same change',
    );
    expect(screen.getByTestId('factory-run-detail-approval-move-1').textContent).toBe(
      'moved to ccccccc · 7 lines differ in 2 files',
    );
  });

  test('a run that reached nothing yet shows only its header', () => {
    renderBody(queueRun({ state: 'requested' }));
    expect(screen.getByTestId('factory-run-detail-title')).toBeTruthy();
    for (const section of ['triage', 'reviews', 'risk-ci', 'threads', 'flow']) {
      expect(screen.queryByTestId(`factory-run-detail-${section}`)).toBeNull();
    }
  });
});

describe('the spec tab (openspec factory-spec-stage)', () => {
  const DRAFT = buildFactorySpec();

  test('open questions with a link to the spec thread', () => {
    renderBody(
      queueRun({
        state: 'needs_spec',
        spec: {
          threadId: 't-spec',
          revision: 1,
          latest: {
            status: 'questions',
            questions: [{ question: 'Which menu?', options: ['User', 'Header'] }],
          },
        },
      }),
    );
    fireEvent.mouseDown(screen.getByTestId('factory-run-detail-tab-spec'), { button: 0 });
    expect(screen.getByTestId('factory-answer-spec')).toHaveTextContent(
      'Which menu? - User - Header',
    );
    fireEvent.click(screen.getByTestId('factory-spec-thread-link'));
    expect(mocks.navigate).toHaveBeenCalledWith(expect.stringContaining('t-spec'));
    expect(screen.queryByTestId('factory-spec-approve')).toBeNull();
  });

  test('a draft is approved naming the revision shown', async () => {
    mocks.approveSpec = vi.fn();
    renderBody(
      queueRun({
        state: 'needs_spec',
        spec: { threadId: 't-spec', revision: 3, latest: { status: 'draft', spec: DRAFT } },
      }),
    );
    fireEvent.mouseDown(screen.getByTestId('factory-run-detail-tab-spec'), { button: 0 });
    const section = screen.getByTestId('factory-run-detail-spec');
    // Every section is open: the member reads all of it before approving.
    expect(section).toHaveTextContent('Where does it live');
    expect(section).toHaveTextContent('In the user menu');
    // The draft reads in the to-spec template (openspec factory-spec-node).
    expect(section).toHaveTextContent('I want to log out from the user menu');
    expect(section).toHaveTextContent('The user menu component test');
    await act(async () => {
      fireEvent.click(screen.getByTestId('factory-spec-approve'));
    });
    expect(mocks.approveSpec).toHaveBeenCalledWith('p1', expect.any(String), 3);
  });

  test('an approved spec shows when, and can be reopened once the run parked', () => {
    renderBody(
      queueRun({
        state: 'waiting_human',
        spec: {
          threadId: 't-spec',
          revision: 3,
          latest: { status: 'draft', spec: DRAFT },
          approved: { spec: DRAFT, revision: 3, by: 'someone', at: new Date().toISOString() },
        },
      }),
    );
    fireEvent.mouseDown(screen.getByTestId('factory-run-detail-tab-spec'), { button: 0 });
    expect(screen.getByTestId('factory-spec-approved')).toHaveTextContent('Approved by a member');
    expect(screen.getByTestId('factory-spec-reopen')).toBeInTheDocument();
    expect(screen.queryByTestId('factory-spec-approve')).toBeNull();
  });
});

describe('the step timeline', () => {
  test('a retried step with both attempts, and a 15 min wait before merge', () => {
    const minAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
    renderBody(
      queueRun({
        state: 'merging',
        currentStep: 'merge',
        stepTimings: [
          {
            step: 'ci',
            visit: '1',
            attempt: 1,
            status: 'failed',
            startedAt: minAgo(100),
            finishedAt: minAgo(90),
          },
          {
            step: 'ci',
            visit: '1',
            attempt: 2,
            status: 'succeeded',
            startedAt: minAgo(90),
            finishedAt: minAgo(80),
          },
          {
            step: 'review',
            visit: '1',
            attempt: 1,
            status: 'succeeded',
            startedAt: minAgo(80),
            finishedAt: minAgo(60),
          },
          {
            step: 'merge',
            visit: '1',
            attempt: 1,
            status: 'running',
            startedAt: minAgo(45),
            finishedAt: null,
          },
        ],
      }),
    );
    expect(screen.getByTestId('factory-run-detail-timing-0')).toHaveTextContent('failed');
    expect(screen.getByTestId('factory-run-detail-timing-1')).toHaveTextContent('attempt 2');
    expect(screen.getByTestId('factory-run-detail-timing-1')).toHaveTextContent('10m');
    expect(screen.getByTestId('factory-run-detail-wait-3')).toHaveTextContent('waited 15m');
    expect(screen.queryByTestId('factory-run-detail-wait-1')).toBeNull();
  });

  test('without timings: no durations, the flow steps with their state', () => {
    renderBody(queueRun({ state: 'working' }));
    expect(screen.queryByTestId('factory-run-detail-timing-0')).toBeNull();
  });

  test('one Flow tab: the timed steps, then the steps not reached', () => {
    const minAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
    renderBody(
      queueRun({
        state: 'working',
        currentStep: 'implement',
        flowSteps: ['triage', 'implement', 'merge'],
        stepTimings: [
          {
            step: 'triage',
            visit: '1',
            attempt: 1,
            status: 'succeeded',
            startedAt: minAgo(10),
            finishedAt: minAgo(8),
          },
        ],
      }),
    );
    expect(screen.queryByTestId('factory-run-detail-tab-timeline')).toBeNull();
    expect(screen.getByTestId('factory-run-detail-timing-0')).toHaveTextContent('triage');
    expect(screen.getByTestId('factory-run-detail-step-merge').dataset.status).toBe('pending');
  });

  // openspec factory-definition-and-measurement, 3.8.
  test('names the hosts the sandbox refused a step under its network policy', () => {
    const step = {
      stepId: 'implement',
      threadId: 't-impl',
      provider: 'claude',
      model: 'sonnet',
      effort: null,
      permissionMode: 'autoEdit',
      allowedTools: null,
      disallowedTools: null,
      thread: 'continue' as const,
    };
    renderBody(
      queueRun({
        state: 'working',
        flowSteps: ['implement'],
        stepOptions: [step, { ...step, refusedHosts: ['registry.npmjs.org:443'] }],
      }),
    );
    expect(screen.getByTestId('factory-run-detail-refused-implement')).toHaveTextContent(
      'implement: the sandbox refused connections to registry.npmjs.org:443',
    );
  });
});

describe('the run search parameter', () => {
  test('a link to a listed run opens its panel; closing removes the parameter', async () => {
    mocks.queue = [queueRun({ id: 'r1', state: 'working' })];
    await renderView('/factory?run=r1');
    expect(await screen.findByTestId('factory-run-detail')).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId('factory-run-detail'), { key: 'Escape' });
    await waitFor(() => expect(location).toBe('/factory'));
  });

  test('a run that is not listed opens nothing and the parameter goes away', async () => {
    mocks.queue = [queueRun({ id: 'r1' })];
    await renderView('/factory?run=gone');
    await waitFor(() => expect(location).toBe('/factory'));
    expect(screen.queryByTestId('factory-run-detail')).toBeNull();
  });

  test("a link to an issue opens its project's newest run of it", async () => {
    mocks.queue = [
      queueRun({ id: 'other', issueNumber: 12, projectId: 'p2' }),
      queueRun({ id: 'new', issueNumber: 12, projectId: 'p1' }),
      queueRun({ id: 'old', issueNumber: 12, projectId: 'p1' }),
    ];
    await renderView(factoryIssuePath('p1', 12));
    expect(await screen.findByTestId('factory-run-detail')).toBeTruthy();
    expect(location).toBe('/factory?run=new');
  });

  test('a link to an issue without a listed run opens the issue', async () => {
    mocks.queue = [];
    await renderView(factoryIssuePath('p1', 12));
    await waitFor(() => expect(location).toBe('/factory'));
    expect(useGitHubItemViewerStore.getState().target).toEqual({
      kind: 'issue',
      projectId: 'p1',
      number: 12,
    });
    useGitHubItemViewerStore.getState().close();
  });

  test('while the runs load, the parameter is kept', async () => {
    mocks.queue = undefined;
    await renderView('/factory?run=r1');
    expect(location).toBe('/factory?run=r1');
  });

  test('the list row details button opens the panel, and the panel follows the run', async () => {
    mocks.queue = [queueRun({ id: 'r1', state: 'reviewing' })];
    const view = await renderView('/factory');
    fireEvent.click(screen.getByTestId('factory-view-details-r1'));
    expect(await screen.findByTestId('factory-run-detail-state')).toHaveTextContent('In review');
    expect(location).toBe('/factory?run=r1');
    mocks.queue = [queueRun({ id: 'r1', state: 'merging' })];
    act(() => {
      view.rerender(
        <MemoryRouter initialEntries={['/factory?run=r1']}>
          <TooltipProvider>
            <FactoryQueueView />
            <LocationProbe />
          </TooltipProvider>
        </MemoryRouter>,
      );
    });
    expect(screen.getByTestId('factory-run-detail-state')).toHaveTextContent('In the merge lane');
  });
});

describe('the analytics layout', () => {
  test('the list header shows no health figures', async () => {
    mocks.queue = [queueRun({ id: 'a', state: 'working' })];
    await renderView('/factory?view=list');
    expect(screen.queryByTestId('factory-view-health')).toBeNull();
    expect(screen.queryByTestId('factory-metrics')).toBeNull();
  });

  test('its health figures cover every listed run, whatever the filters', async () => {
    mocks.queue = [
      queueRun({ id: 'a', state: 'working' }),
      queueRun({ id: 'b', state: 'failed', projectId: 'p2' }),
    ];
    await renderView('/factory?view=analytics');
    expect(screen.getByTestId('factory-view-health-in-flight')).toHaveTextContent('1');
    await act(async () => {
      fireEvent.click(screen.getByTestId('factory-view-active-filter'));
    });
    fireEvent.click(screen.getByTestId('factory-view-show-active'));
    fireEvent.change(screen.getByTestId('factory-view-search-input'), {
      target: { value: '#999' },
    });
    expect(screen.getByTestId('factory-view-health-in-flight')).toHaveTextContent('1');
    expect(screen.getByTestId('factory-view-health-needs-person')).toHaveTextContent('1');
    expect(screen.getByTestId('factory-view-health-first-pass')).toHaveTextContent('—');
  });

  test('a banner for the project whose factory has an open incident, none for the other', async () => {
    mocks.queue = [queueRun({ id: 'a' }), queueRun({ id: 'b', projectId: 'p2' })];
    mocks.incidents = {
      p2: {
        id: 'i1',
        repo: 'acme/app',
        baseBranch: 'main',
        state: 'reported',
        redSha: 'abc',
        openedAt: new Date().toISOString(),
        closedAt: null,
        candidates: [],
        result: {
          decision: 'revert',
          reason: 'the tests broke',
          culpritPrUrl: 'https://github.com/acme/app/pull/34',
          revertPrUrl: 'https://github.com/acme/app/pull/50',
        },
      },
    };
    await renderView('/factory');
    expect(screen.queryByTestId('factory-view-incident-p1')).toBeNull();
    const banner = screen.getByTestId('factory-view-incident-p2');
    expect(banner).toHaveTextContent('main');
    expect(banner).toHaveTextContent('acme/app');
    expect(screen.getByTestId('factory-view-incident-p2-culprit').getAttribute('href')).toContain(
      '/pull/34',
    );
    expect(screen.getByTestId('factory-view-incident-p2-revert').getAttribute('href')).toContain(
      '/pull/50',
    );
    expect(screen.getByTestId('factory-view-incident-p2-close')).toBeTruthy();
  });
});

describe('the run panel tabs', () => {
  test('one tab per section with something to show; a section shows when its tab is picked', () => {
    renderBody(
      queueRun({
        state: 'reviewing',
        triage: {
          decision: 'ready',
          at: new Date().toISOString(),
          threadId: 't-tri',
          items: ['Must pass lint'],
        },
        reviews: [verdict('aaa1111ff', true, 't-rev-1')],
      }),
    );
    const tabs = screen.getByTestId('factory-run-detail-tabs');
    expect(within(tabs).getByTestId('factory-run-detail-tab-triage')).toBeTruthy();
    expect(within(tabs).getByTestId('factory-run-detail-tab-reviews')).toBeTruthy();
    // No proof yet: no tab for it.
    expect(within(tabs).queryByTestId('factory-run-detail-tab-proof')).toBeNull();
    // Only the picked tab's section is shown.
    expect(screen.queryByTestId('factory-run-detail-reviews')).toBeNull();
    fireEvent.click(screen.getByTestId('factory-run-detail-tab-reviews'));
    expect(screen.getByTestId('factory-run-detail-reviews')).toBeTruthy();
  });
});

describe('the agent threads tab', () => {
  test('every row reads role, steps and "Thread"; a loaded thread\'s title stays out of the row', () => {
    mocks.threads = {
      't-impl': { id: 't-impl', title: '[Factory] #479 A very long thread title' },
    };
    renderBody(
      queueRun({
        state: 'working',
        threadIds: ['t-impl'],
        stepOptions: [
          {
            stepId: 'implement',
            threadId: 't-impl',
            provider: 'claude',
            model: 'opus',
            effort: null,
            permissionMode: 'autoEdit',
            allowedTools: null,
            disallowedTools: null,
            thread: 'continue',
          },
        ],
      }),
    );
    fireEvent.mouseDown(screen.getByTestId('factory-run-detail-tab-threads'), { button: 0 });
    const link = screen.getByTestId('factory-run-detail-thread-t-impl');
    expect(link).toHaveTextContent('Thread');
    const row = link.closest('li')!;
    expect(row).toHaveTextContent('implement');
    expect(row).not.toHaveTextContent('A very long thread title');
    mocks.threads = {};
  });

  test('shows the cost of its threads once it is recorded (openspec factory-outcomes-over-time)', () => {
    renderBody(
      queueRun({
        state: 'merged',
        threadIds: ['t-impl'],
        costUsd: 1.5,
        stepOptions: [
          {
            stepId: 'implement',
            threadId: 't-impl',
            provider: 'claude',
            model: 'opus',
            effort: null,
            permissionMode: 'autoEdit',
            allowedTools: null,
            disallowedTools: null,
            thread: 'continue',
          },
        ],
      }),
    );
    fireEvent.mouseDown(screen.getByTestId('factory-run-detail-tab-threads'), { button: 0 });
    expect(screen.getByTestId('factory-run-detail-cost')).toHaveTextContent('$1.50');
  });

  test('shows what its merge became: watching, held, or the signal with its link', () => {
    const base = {
      mergedAt: '2026-12-01T10:00:00.000Z',
      watchUntil: '2026-12-15T10:00:00.000Z',
      signal: null,
      signalRef: null,
      signalAt: null,
    };
    const prUrl = 'https://github.com/o/r/pull/34';
    const { unmount } = renderBody(
      queueRun({ state: 'merged', prUrl, mergeCheck: { ...base, state: 'watching' } }),
    );
    expect(screen.getAllByTestId('factory-run-detail-durability')[0]).toHaveTextContent(
      'Watched until',
    );
    unmount();
    const held = renderBody(
      queueRun({ state: 'merged', prUrl, mergeCheck: { ...base, state: 'held' } }),
    );
    expect(screen.getAllByTestId('factory-run-detail-durability')[0]).toHaveTextContent('Held');
    held.unmount();
    renderBody(
      queueRun({
        state: 'merged',
        prUrl,
        mergeCheck: {
          ...base,
          state: 'regressed',
          signal: 'reopened',
          signalRef: '33',
          signalAt: '2026-12-03T10:00:00.000Z',
        },
      }),
    );
    expect(screen.getAllByTestId('factory-run-detail-durability')[0]).toHaveTextContent(
      'Its issue was reopened',
    );
    expect(screen.getAllByTestId('factory-run-detail-durability-link-external')[0]).toHaveAttribute(
      'href',
      'https://github.com/o/r/issues/33',
    );
  });
});
