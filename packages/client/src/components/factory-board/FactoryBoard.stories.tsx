import {
  factoryBaseMissingText,
  HIGH_RISK_HOLD,
  type FactoryQueueLane,
} from '@funny/shared/contracts/factory';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';
import { expect, within } from 'storybook/test';

import { FactoryNowContext } from '@/components/factory-board/factory-now';
import { FactoryBoard } from '@/components/factory-board/FactoryBoard';
import { FactoryRunCard } from '@/components/factory-board/FactoryRunCard';
import { buildFactoryRun } from '@/data/factory/testing';
import type { FactoryQueueRun, FactoryRun } from '@/lib/api/factory';

/**
 * The factory view's board (openspec factory-pipeline-board): a column per
 * pipeline stage, each run placed by its state, with its flow strip, gate
 * chips and why it waits. Read-only: only the server moves a run.
 */
const meta = {
  title: 'Factory/FactoryBoard',
  component: FactoryBoard,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <MemoryRouter>
        <Story />
      </MemoryRouter>
    ),
  ],
} satisfies Meta<typeof FactoryBoard>;

export default meta;
type Story = StoryObj<typeof meta>;

const NOW = Date.parse('2026-11-23T12:00:00.000Z');
const ago = (hours: number) => new Date(NOW - hours * 3600_000).toISOString();
const FLOW = [
  'triage',
  'implement',
  'pull-request',
  'address',
  'regression-proof',
  'ci',
  'review',
  'merge',
];
const PR = (n: number) => `https://github.com/acme/app/pull/${n}`;

let next = 40;
const run = (state: FactoryRun['state'], over: Partial<FactoryRun> = {}): FactoryQueueRun => {
  next += 1;
  return {
    ...buildFactoryRun({
      id: `run-${next}`,
      issueNumber: next,
      state,
      flowSteps: state === 'requested' ? [] : FLOW,
      startedAt: ago(6),
      admittedAt: state === 'requested' ? null : ago(3),
      completedAt: null,
      threadIds: ['thread-1'],
      ...over,
    }),
    projectId: 'p1',
  };
};

const verdict = (sha: string, pass: boolean) => ({
  sha,
  verdict: pass ? ('pass' as const) : ('fail' as const),
  findings: pass ? [] : [{ severity: 'high' as const, title: 'Missing null check' }],
  reviewedAt: ago(1),
});

/** One flow node execution, `start` and `end` in hours before NOW (`end` null: running). */
const tm = (step: string, start: number, end: number | null) => ({
  step,
  visit: '1',
  attempt: 1,
  status: end === null ? ('running' as const) : ('succeeded' as const),
  startedAt: ago(start),
  finishedAt: end === null ? null : ago(end),
});

const RUNS: FactoryQueueRun[] = [
  run('requested', { queueOrder: 1, waitReason: { kind: 'paths-overlap', blockers: [47] } }),
  run('requested', { queueOrder: 2, waitReason: { kind: 'blocker-in-progress', blockers: [44] } }),
  run('triaging', { currentStep: 'triage' }),
  run('working', { currentStep: 'implement' }),
  run('fixing', { currentStep: 'address', prUrl: PR(12) }),
  run('waiting_ci', {
    currentStep: 'ci',
    prUrl: PR(13),
    risk: { headSha: 'abc1234', level: 'low', reasons: [] },
    regressionProof: { headSha: 'abc1234', verdict: 'pass', ranAt: ago(1) },
  }),
  run('reviewing', {
    currentStep: 'review',
    prUrl: PR(14),
    reviews: [verdict('aaa1111', false)],
    risk: { headSha: 'bbb2222', level: 'low', reasons: [] },
    stepTimings: [
      tm('implement', 5, 4),
      tm('ci', 4, 3.5),
      tm('review', 3.4, 3),
      tm('address', 3, 2.2),
      tm('review', 2, null),
    ],
  }),
  run('merging', {
    currentStep: 'merge',
    prUrl: PR(15),
    reviews: [verdict('ccc3333', true)],
    risk: { headSha: 'ccc3333', level: 'low', reasons: [] },
    regressionProof: { headSha: 'ccc3333', verdict: 'pass', ranAt: ago(1) },
    stepTimings: [tm('implement', 4, 3), tm('ci', 3, 2.5), tm('review', 2.5, 0.4)],
  }),
  run('waiting_human', {
    currentStep: 'merge',
    prUrl: PR(16),
    failureReason: 'high risk',
    reviews: [verdict('ddd4444', true)],
    risk: { headSha: 'ddd4444', level: 'high', reasons: ['touches packages/server/src/auth'] },
  }),
  run('needs_info', {
    currentStep: 'triage',
    triage: { decision: 'needs_info', at: ago(2), items: ['Which page?', 'Which browser?'] },
  }),
  run('failed', { currentStep: 'ci', failureReason: 'CI kept failing after 3 fixes' }),
  run('no_change', { currentStep: 'implement' }),
  run('merged', {
    completedAt: ago(2),
    prUrl: PR(17),
    stepTimings: [
      tm('implement', 9, 8),
      tm('ci', 8, 7.6),
      tm('review', 7.6, 7.1),
      tm('merge', 7, 2),
    ],
  }),
  run('stopped', { completedAt: ago(5) }),
  run('merged', { completedAt: ago(80) }),
];

export const EveryState: Story = {
  args: {
    runs: RUNS,
    projectNameById: new Map([['p1', 'acme/app']]),
    now: NOW,
    singleProjectId: null,
    onSelect: () => {},
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId('factory-board-column-review')).toBeInTheDocument();
    // A run finished days ago still shows in Done.
    const oldMerged = RUNS.at(-1)!;
    await expect(
      within(canvas.getByTestId('factory-board-column-done')).getByTestId(
        `factory-board-card-${oldMerged.id}`,
      ),
    ).toBeInTheDocument();
  },
};

export const Empty: Story = { args: { ...EveryState.args, runs: [] } };

/** The lane `posthog` delivering 11 runs to `qa` through its finish pull request #2183. */
const POSTHOG: FactoryQueueLane = {
  projectId: 'p1',
  name: 'posthog',
  label: 'lane:posthog',
  branch: 'lane/posthog',
  branchUrl: null,
  repoUrl: 'https://github.com/acme/app',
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
  finishPrUrl: PR(2183),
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
  finishReview: 'changes_requested',
  finishComments: { waiting: 0, followUps: [2201, 2202] },
};

/**
 * Delivery (openspec factory-delivery): a run whose own pull request
 * waits to be merged, and a lane card holding the runs that merged into the
 * lane while its finish pull request has changes requested. None is in Done.
 */
export const AwaitingMerge: Story = {
  args: {
    ...EveryState.args,
    runs: [
      run('waiting_human', { prUrl: PR(301), delivery: true, completedAt: ago(1) }),
      ...Array.from({ length: 11 }, (_, i) =>
        run('merged', { lane: 'posthog', prUrl: PR(2137 + i), completedAt: ago(2 + i) }),
      ),
    ],
    lanes: [POSTHOG],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const column = within(canvas.getByTestId('factory-board-column-delivery'));
    await expect(column.getByTestId('factory-lane-delivery-posthog')).toBeInTheDocument();
    await expect(
      within(canvas.getByTestId('factory-board-column-done')).queryAllByTestId(
        /^factory-board-card-/,
      ),
    ).toHaveLength(0);
  },
};

export const Card: StoryObj<typeof FactoryRunCard> = {
  render: () => (
    <div className="w-92 p-3">
      <FactoryNowContext value={NOW}>
        <FactoryRunCard run={RUNS[6]!} projectName="acme/app" onSelect={() => {}} />
      </FactoryNowContext>
    </div>
  ),
};

/** A run at `merge` whose review of head `ab341c9` passed, with what the server says it waits for. */
const atMerge = (
  issueNumber: number,
  state: FactoryRun['state'],
  activeWait: FactoryRun['activeWait'],
  over: Partial<FactoryRun> = {},
) =>
  run(state, {
    issueNumber,
    currentStep: 'merge',
    prUrl: PR(issueNumber + 17),
    reviews: [verdict('ab341c9', true)],
    risk: { headSha: 'ab341c9', level: 'low', reasons: [] },
    activeWait,
    ...over,
  });

/** One card alone, at a board column's width. */
const oneCard = (card: FactoryQueueRun): StoryObj<typeof FactoryRunCard> => ({
  render: () => (
    <div className="w-92 p-3">
      <FactoryNowContext value={NOW}>
        <FactoryRunCard run={card} projectName="acme/app" onSelect={() => {}} />
      </FactoryNowContext>
    </div>
  ),
});

/** One card in its column, with the state chip the wait gives it. */
const waitStory = (card: FactoryQueueRun, label: string): Story => ({
  args: { ...EveryState.args, runs: [card] },
  play: async ({ canvasElement }) => {
    const chip = within(canvasElement).getByTestId(`factory-board-state-${card.id}`);
    await expect(chip).toHaveTextContent(label);
  },
});

/** Issue #618: the run's branch flow, `base ← head`, its pull request's base once it has one. */
const NORMAL_FLOW = run('pr_open', { baseBranch: 'master', prBase: 'master', prUrl: PR(591) });

export const BranchFlow: StoryObj<typeof FactoryRunCard> = {
  ...oneCard(NORMAL_FLOW),
  play: async ({ canvasElement }) => {
    const flow = within(canvasElement).getByTestId(`factory-board-branch-flow-${NORMAL_FLOW.id}`);
    await expect(flow).toHaveTextContent(`master←${NORMAL_FLOW.headBranch}`);
    await expect(flow).not.toHaveAttribute('data-problem');
  },
};

/** A lane's run starts from and merges into the lane's branch. */
export const BranchFlowLaneBase = oneCard(
  run('pr_open', {
    lane: 'posthog',
    baseBranch: 'lane/posthog',
    prBase: 'lane/posthog',
    prUrl: PR(592),
  }),
);

/** The pull request merges into another branch than the run's base: a warning. */
const MISMATCHED_FLOW = run('pr_open', {
  baseBranch: 'qa',
  prBase: 'master',
  prUrl: PR(593),
});

export const BranchFlowMismatchedPrBase: StoryObj<typeof FactoryRunCard> = {
  ...oneCard(MISMATCHED_FLOW),
  play: async ({ canvasElement }) => {
    const flow = within(canvasElement).getByTestId(
      `factory-board-branch-flow-${MISMATCHED_FLOW.id}`,
    );
    await expect(flow).toHaveAttribute('data-problem', 'pr-base-mismatch');
  },
};

/** The run's base no longer exists on GitHub (issue #604): parked, the chip in danger. */
export const BranchFlowMissingBase = oneCard(
  run('waiting_human', {
    baseBranch: 'release/2026-11',
    failureReason: factoryBaseMissingText('release/2026-11'),
    completedAt: ago(1),
  }),
);

/** Review passed, waiting for the repository's merge lane, held by #591 (issue #619). */
export const WaitingForMergeLane = waitStory(
  atMerge(589, 'reviewing', { kind: 'merge-lane', behindIssue: 591 }),
  'Waiting for merge lane (behind #591)',
);

const HIGH_RISK = { headSha: 'ab341c9', level: 'high' as const, reasons: ['touches .funny/**'] };

/**
 * Held at the merge for its risk: the wait, the controls and the approve
 * action are what the server derives from the stored run (none passed here).
 */
const held = run('waiting_human', {
  issueNumber: 593,
  currentStep: 'merge',
  prUrl: PR(610),
  reviews: [verdict('ab341c9', true)],
  risk: HIGH_RISK,
  failureReason: HIGH_RISK_HOLD,
});
export const NeedsApproval: Story = {
  args: { ...EveryState.args, runs: [held] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId(`factory-board-state-${held.id}`)).toHaveTextContent(
      'Needs approval',
    );
    await expect(canvas.getByTestId(`factory-board-approve-${held.id}`)).toBeInTheDocument();
  },
};

/** High risk and still behind the merge lane: not held yet, so no approve action. */
const notHeldYet = atMerge(
  594,
  'reviewing',
  { kind: 'needs-approval', lane: { behindIssue: 591 } },
  { risk: HIGH_RISK },
);
export const NeedsApprovalBehindLane: Story = {
  args: { ...EveryState.args, runs: [notHeldYet] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId(`factory-board-state-${notHeldYet.id}`)).toHaveTextContent(
      'Needs approval',
    );
    await expect(canvas.queryByTestId(`factory-board-approve-${notHeldYet.id}`)).toBeNull();
  },
};

/** Merging, its `security` check still running. */
export const MergingCiRunning = waitStory(
  atMerge(591, 'merging', { kind: 'merging-ci', pendingChecks: ['security'] }),
  'Merging · CI running',
);

/** Merging through GitHub's merge queue, second in line. */
export const InMergeQueue = waitStory(
  atMerge(595, 'merging', { kind: 'merge-queue', position: 2 }),
  "In GitHub's merge queue · #2",
);

/** At `wait_ci`, and GitHub does not answer the reads of its checks (issue #771). */
export const WaitingForGithub = waitStory(
  run('waiting_ci', {
    issueNumber: 771,
    currentStep: 'ci',
    prUrl: PR(788),
    activeWait: { kind: 'github', cause: 'transient', resetAt: null },
  }),
  'Waiting for GitHub',
);
