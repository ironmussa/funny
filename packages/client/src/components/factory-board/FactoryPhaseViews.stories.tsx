import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';
import { expect, userEvent, within } from 'storybook/test';

import { FactoryBoard } from '@/components/factory-board/FactoryBoard';
import { FactoryPhasesBoard } from '@/components/factory-board/FactoryPhasesBoard';
import { FactoryStepperList } from '@/components/factory-board/FactoryStepperList';
import { factoryRunDependencies } from '@/components/factory-board/run-dependencies';
import { buildFactoryRun } from '@/data/factory/testing';
import type { FactoryQueueRun, FactoryRun } from '@/lib/api/factory';

/**
 * EXPERIMENT: two ways to show the factory's runs, next to the 10-column board
 * they would replace, on the same sample runs. Blocked runs are spread over
 * several phases on purpose: the question is whether you still see where each
 * one stopped.
 */
const meta = {
  title: 'Factory/Experiments/Phase views',
  parameters: { layout: 'fullscreen' },
  // The cards' thread links navigate.
  decorators: [
    (Story) => (
      <MemoryRouter>
        <Story />
      </MemoryRouter>
    ),
  ],
} satisfies Meta;

export default meta;

const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const ago = (hours: number) => new Date(NOW - hours * 3600_000).toISOString();
const FLOW = ['triage', 'implement', 'pull-request', 'regression-proof', 'ci', 'review', 'merge'];
const PR = (n: number) => `https://github.com/acme/app/pull/${n}`;

let issue = 500;
const run = (
  state: FactoryRun['state'],
  title: string,
  idleHours: number,
  over: Partial<FactoryRun> = {},
): FactoryQueueRun => {
  issue += 1;
  return {
    ...buildFactoryRun({
      id: `exp-${issue}`,
      issueNumber: issue,
      issueTitle: title,
      state,
      flowSteps: state === 'requested' ? [] : FLOW,
      startedAt: ago(idleHours + 4),
      admittedAt: state === 'requested' ? null : ago(idleHours),
      completedAt: null,
      threadIds: [],
      ...over,
    }),
    projectId: issue % 3 === 0 ? 'p2' : 'p1',
  };
};

const SAMPLE: FactoryQueueRun[] = [
  // Queue
  run('requested', 'Add CSV export to reports', 1, { queueOrder: 1 }),
  run('requested', 'Dark mode for the settings page', 2, { queueOrder: 2 }),
  run('queued', 'Rate limit the public API', 0.2, { queueOrder: 0 }),
  // Build
  run('triaging', 'Fix login redirect loop', 0.3, { currentStep: 'triage' }),
  run('working', 'Paginate the audit log', 1.5, { currentStep: 'implement' }),
  run('fixing', 'Flaky upload test', 0.7, { currentStep: 'address', prUrl: PR(81) }),
  run('needs_info', 'Export breaks on Safari', 20, {
    currentStep: 'triage',
    triage: { decision: 'needs_info', at: ago(20), items: ['Which Safari version?'] },
  }),
  run('needs_spec', 'New billing tiers', 30, { currentStep: 'triage' }),
  run('failed', 'Migrate cron to Effect', 6, {
    currentStep: 'implement',
    failureReason: 'The agent stopped: tests kept failing',
  }),
  // Verify
  run('waiting_ci', 'Cache project list', 0.4, { currentStep: 'ci', prUrl: PR(82) }),
  run('pr_open', 'Tidy the factory header', 0.1, { currentStep: 'pull-request', prUrl: PR(83) }),
  run('reviewing', 'Retry webhooks with backoff', 0.8, { currentStep: 'review', prUrl: PR(84) }),
  run('failed', 'Upgrade to React 19.2', 9, {
    currentStep: 'ci',
    prUrl: PR(85),
    failureReason: 'CI kept failing after 3 fixes',
  }),
  run('on_hold', 'Rewrite the search index', 48, {
    currentStep: 'review',
    prUrl: PR(86),
    hold: { reason: 'Waiting for the design review', at: ago(48), userId: 'u1', from: 'reviewing' },
  }),
  // Land
  run('merging', 'Remove the legacy flag', 0.2, { currentStep: 'merge', prUrl: PR(87) }),
  run('waiting_human', 'Touch auth middleware', 3, {
    currentStep: 'merge',
    prUrl: PR(88),
    failureReason: 'high risk',
    risk: { headSha: 'ddd4444', level: 'high', reasons: ['touches packages/server/src/auth'] },
    controls: ['approve-merge', 'retry', 'stop'],
  }),
  // Done
  run('merged', 'Fix typo in onboarding', 26, { completedAt: ago(26), prUrl: PR(70) }),
  run('merged', 'Faster thread list', 5, { completedAt: ago(5), prUrl: PR(71) }),
  run('stopped', 'Try the new tokenizer', 40, { completedAt: ago(40) }),
  run('no_change', 'Already fixed: stale cache', 12, { currentStep: 'implement' }),
];

const projectNameById = new Map([
  ['p1', 'acme/app'],
  ['p2', 'acme/api'],
]);
const common = { runs: SAMPLE, projectNameById, now: NOW, onSelect: () => {} };

export const PhasesBoard: StoryObj = {
  render: () => (
    <div className="flex h-screen flex-col">
      <FactoryPhasesBoard {...common} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // A run that failed in CI is in Stopped, labelled Needs you; its chip says it stopped in CI.
    const failedCi = SAMPLE.find((r) => r.issueTitle === 'Upgrade to React 19.2')!;
    const stopped = within(canvas.getByTestId('factory-phases-column-stopped'));
    await expect(stopped.getByTestId(`factory-phases-attention-${failedCi.id}`)).toHaveTextContent(
      'Needs you',
    );
    await expect(stopped.getByTestId(`factory-phases-step-${failedCi.id}`)).toHaveTextContent(
      'CI · Failed',
    );
    // The Waiting filter keeps only the runs that wait.
    await userEvent.click(canvas.getByTestId('factory-phases-filter-stopped-waiting'));
    await expect(stopped.queryByTestId(`factory-phases-attention-${failedCi.id}`)).toBeNull();
  },
};

const HELD: FactoryQueueRun[] = [
  run('waiting_human', 'Name the cause of a failed proof', 8, {
    issueNumber: 772,
    currentStep: 'pull-request',
    prUrl: PR(802),
    failureReason: 'create_pr[pull-request] failed: GitHub answered 422',
  }),
  run('waiting_ci', "Close an automation's permanent issue once its sub-issues are closed", 7, {
    issueNumber: 796,
    currentStep: 'ci',
    prUrl: PR(805),
    activeWait: { kind: 'blocker', issue: 772 },
  }),
  run('reviewing', 'Remove the virtual message list', 1, {
    issueNumber: 782,
    currentStep: 'review',
    prUrl: PR(801),
  }),
  run('waiting_ci', 'Archive 18 completed openspec changes', 8, {
    issueNumber: 724,
    currentStep: 'ci',
    prUrl: PR(804),
    activeWait: { kind: 'blocker', issue: 782 },
  }),
  run('requested', 'Cache the policy version', 6, {
    issueNumber: 680,
    waitReason: { kind: 'paths-overlap', blockers: [782] },
  }),
];

/** Runs that wait on other issues, and the runs that hold them up. */
export const HeldRuns: StoryObj = {
  render: () => (
    <div className="flex h-screen flex-col">
      <FactoryPhasesBoard {...common} runs={HELD} dependencies={factoryRunDependencies(HELD)} />
    </div>
  ),
};

export const StepperList: StoryObj = {
  render: () => (
    <div className="flex h-screen flex-col">
      <FactoryStepperList {...common} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const rows = canvas.getAllByTestId(/^factory-stepper-row-/);
    // Needs-you runs come first, the longest stuck on top (needs_spec, 30h).
    const needsSpec = SAMPLE.find((r) => r.state === 'needs_spec')!;
    await expect(rows[0]).toHaveAttribute('data-testid', `factory-stepper-row-${needsSpec.id}`);
    // Clicking a funnel stage filters the list to it.
    await userEvent.click(canvas.getByTestId('factory-stepper-funnel-merge'));
    await expect(canvas.getAllByTestId(/^factory-stepper-row-/)).toHaveLength(2);
  },
};

/** The current 10-column board on the same runs, to compare. */
export const CurrentBoard: StoryObj = {
  render: () => (
    <div className="flex h-screen flex-col">
      <FactoryBoard {...common} singleProjectId={null} />
    </div>
  ),
};

export const Empty: StoryObj = {
  render: () => (
    <div className="flex h-screen flex-col gap-4">
      <FactoryPhasesBoard {...common} runs={[]} />
      <FactoryStepperList {...common} runs={[]} />
    </div>
  ),
};
