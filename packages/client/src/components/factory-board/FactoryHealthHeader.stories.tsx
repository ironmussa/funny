import { USAGE_HOLD_REASON } from '@funny/shared/contracts/factory';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';

import {
  FactoryHealthStats,
  FactoryIncidentBanners,
} from '@/components/factory-board/FactoryHealthHeader';
import { buildFactoryRun, seedFactorySettings } from '@/data/factory/testing';
import type { FactoryQueueRun, FactoryRun } from '@/lib/api/factory';

/**
 * The factory view's health (openspec factory-run-detail): figures over the
 * listed runs, and a banner for a factory paused by an incident.
 */
const meta = {
  title: 'Factory/FactoryHealthHeader',
  component: FactoryHealthStats,
} satisfies Meta<typeof FactoryHealthStats>;

export default meta;
type Story = StoryObj<typeof meta>;

const NOW = Date.parse('2026-11-23T12:00:00.000Z');
const ago = (hours: number) => new Date(NOW - hours * 3600_000).toISOString();
const run = (
  id: string,
  state: FactoryRun['state'],
  over: Partial<FactoryRun> = {},
): FactoryQueueRun => ({
  ...buildFactoryRun({
    id,
    state,
    startedAt: ago(20),
    admittedAt: ago(18),
    completedAt: null,
    ...over,
  }),
  projectId: 'p1',
});
const passed = { sha: 'a', verdict: 'pass' as const, findings: [], reviewedAt: ago(3) };
const failed = {
  ...passed,
  verdict: 'fail' as const,
  findings: [{ severity: 'high' as const, title: 'bug' }],
};

const RUNS = [
  run('r1', 'working'),
  run('r2', 'reviewing', { reviews: [failed] }),
  run('r3', 'waiting_human', { reviews: [passed] }),
  run('r4', 'merged', { completedAt: ago(2), reviews: [passed] }),
  run('r5', 'merged', { completedAt: ago(30), reviews: [passed] }),
];

export const Figures: Story = {
  args: { runs: RUNS, now: NOW },
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).getByTestId('factory-view-health-first-pass'),
    ).toHaveTextContent('75%');
  },
};

type FactorySettingsSeed = Parameters<typeof seedFactorySettings>[1];

/** A running factory's settings, without incident or block. */
const SETTINGS = {
  projectId: 'p1',
  enabled: true,
  mode: 'automatic',
  label: 'factory',
  flowName: 'issue-to-merge',
  maxConcurrent: 4,
  usageHoldPercent: 90,
  autoMerge: 'low_risk',
  sensitivePaths: [],
  sizeGateEnabled: false,
  maxLowRiskLines: 400,
  approvalAdjustMaxLines: 0,
  sizeIgnoredPaths: [],
  overlapIgnoredPaths: [],
  stageLimits: {},
  stepOverrides: {},
  stageAgents: {},
  batch: { size: 5, waitSeconds: 60 },
  dependencies: 'wait',
  tooBig: 'ask',
  commitSpecPath: '',
  holdPathsAwaitingApproval: false,
  prComments: false,
  prCommentBots: [],
  prCommentsSince: null,
  baseBranch: '',
  laneLabelPrefix: 'feature:',
  laneBranchPrefix: 'feature/',
  laneFinishBranch: '',
  blockedReason: null,
  updatedAt: ago(1),
} satisfies Partial<FactorySettingsSeed>;

export const WithIncident: Story = {
  args: { runs: RUNS, now: NOW },
  render: (args) => {
    seedFactorySettings('p1', {
      ...SETTINGS,
      incident: {
        id: 'i1',
        repo: 'acme/app',
        baseBranch: 'main',
        state: 'reported',
        redSha: 'abc1234',
        openedAt: ago(1),
        closedAt: null,
        candidates: [],
        result: {
          decision: 'revert',
          reason: 'The logout change broke the session tests.',
          culpritPrUrl: 'https://github.com/acme/app/pull/34',
          revertPrUrl: 'https://github.com/acme/app/pull/50',
        },
      },
    });
    return (
      <div className="flex flex-col gap-2">
        <FactoryHealthStats {...args} />
        <FactoryIncidentBanners runs={args.runs} />
      </div>
    );
  },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByTestId('factory-view-incident-p1'),
    ).toBeInTheDocument();
  },
};

/** The failed checks of the base branch run again (openspec factory-flaky-base-recheck). */
const recheckStory = (holds: boolean): Story => ({
  args: { runs: RUNS, now: NOW },
  render: (args) => {
    seedFactorySettings('p1', {
      ...SETTINGS,
      incident: {
        id: 'i1',
        repo: 'acme/app',
        baseBranch: 'main',
        state: 'confirming',
        redSha: 'abc1234',
        openedAt: ago(1),
        closedAt: null,
        candidates: [],
        result: null,
        recheck: { checks: ['test (client)'], holds },
      },
    });
    return <FactoryIncidentBanners runs={args.runs} />;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByTestId('factory-view-incident-p1-recheck')).toBeInTheDocument();
    await expect(canvas.queryAllByTestId('factory-view-incident-p1-close')).toHaveLength(
      holds ? 1 : 0,
    );
  },
});

/** New issues wait for the re-run. */
export const RecheckPauses: Story = recheckStory(true);

/** The checks had passed on the same commit: the factory keeps working. */
export const RecheckGoesOn: Story = recheckStory(false);

export const Blocked: Story = {
  args: { runs: RUNS, now: NOW },
  render: (args) => {
    seedFactorySettings('p1', {
      ...SETTINGS,
      blockedReason:
        "Your factory for this project runs in a sandbox, and sandboxes cannot start now: Sandboxes install the runner from the server's commit, and the local commit a10735ff0 is not pushed: push it to https://github.com/ironmussa/funny.git (or set FUNNY_BUILD_COMMIT to a pushed commit).",
      incident: null,
    });
    return <FactoryIncidentBanners runs={args.runs} />;
  },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByTestId('factory-view-blocked-p1'),
    ).toHaveTextContent('a10735ff0 is not pushed');
  },
};

/** The member's account usage limit pauses the factory (openspec factory-account-limit-pause). */
export const WithAccountLimit: Story = {
  args: { runs: RUNS, now: NOW },
  render: (args) => {
    seedFactorySettings('p1', {
      ...SETTINGS,
      accountLimit: {
        state: 'paused',
        resetsAt: '2026-11-23T14:40:00.000Z',
        window: 'five_hour',
        openedAt: ago(1),
      },
    });
    return <FactoryIncidentBanners runs={args.runs} />;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByTestId('factory-view-account-limit-p1-title'),
    ).toHaveTextContent('Account usage limit until');
    await expect(canvas.getByTestId('factory-view-account-limit-p1-resume')).toBeEnabled();
  },
};

/** The provider gave no reset time: the factory checks again on its own after a while. */
export const WithAccountLimitUnknownReset: Story = {
  args: { runs: RUNS, now: NOW },
  render: (args) => {
    seedFactorySettings('p1', {
      ...SETTINGS,
      accountLimit: { state: 'paused', resetsAt: null, window: null, openedAt: ago(1) },
    });
    return <FactoryIncidentBanners runs={args.runs} />;
  },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByTestId('factory-view-account-limit-p1-title'),
    ).toHaveTextContent('reset time unknown');
  },
};

/** The account's 5-hour usage reached the factory's threshold: nothing new starts (issue #799). */
export const WithUsageHold: Story = {
  args: { runs: RUNS, now: NOW },
  render: (args) => {
    seedFactorySettings('p1', {
      ...SETTINGS,
      blockedReason: `${USAGE_HOLD_REASON} is at 93 %.`,
      usageHold: { utilization: 93.4, threshold: 90, resetsAt: '2026-11-23T14:40:00.000Z' },
    });
    return <FactoryIncidentBanners runs={args.runs} />;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const notice = await canvas.findByTestId('factory-view-account-usage-p1');
    await expect(notice).toHaveTextContent('No new runs start');
    await expect(notice).toHaveTextContent('93%');
    // It is not the red notice of a factory that cannot run.
    await expect(canvas.queryByTestId('factory-view-blocked-p1')).toBeNull();
  },
};

/** The provider gave no reset time with the usage. */
export const WithUsageHoldUnknownReset: Story = {
  args: { runs: RUNS, now: NOW },
  render: (args) => {
    seedFactorySettings('p1', {
      ...SETTINGS,
      usageHold: { utilization: 100, threshold: 90, resetsAt: null },
    });
    return <FactoryIncidentBanners runs={args.runs} />;
  },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByTestId('factory-view-account-usage-p1'),
    ).toHaveTextContent('reset time unknown');
  },
};
