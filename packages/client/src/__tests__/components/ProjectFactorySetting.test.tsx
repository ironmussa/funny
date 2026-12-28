import { beforeEach, describe, expect, test, vi, type Mock, mock } from 'bun:test';

import { USAGE_HOLD_REASON } from '@funny/shared/contracts/factory';
import { act, fireEvent as rtlFireEvent, render, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import type { FactoryFlowValidation, FactoryReadiness, FactorySettings } from '@/lib/api/factory';

interface FactoryMocks {
  settings: FactorySettings | null;
  save: Mock<(...args: any[]) => any>;
  closeIncident: Mock<(...args: any[]) => any>;
  proposeQueueCi: Mock<(...args: any[]) => any>;
  toastError: Mock<(...args: any[]) => any>;
  toastSuccess: Mock<(...args: any[]) => any>;
  canSteer: boolean;
  /** Whether the flow's review step resolves to the implementer's provider and model. */
  sameReviewer: boolean | undefined;
  /** What Validate flow answers once asked. */
  validation: FactoryFlowValidation | undefined;
  /** Error returned when Validate flow could not check the repository. */
  validationError: Error | null;
  /** How the repository merges through the merge queue. */
  readiness: FactoryReadiness | undefined;
}

const EMPTY_BRANCHES = {
  branches: [] as string[],
  remoteBranches: [] as string[],
  defaultBranch: null,
  currentBranch: null,
};

const mocks = ((): FactoryMocks => ({
  settings: null,
  save: vi.fn(),
  closeIncident: vi.fn(),
  proposeQueueCi: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  canSteer: true,
  sameReviewer: undefined,
  validation: undefined,
  validationError: null,
  readiness: undefined,
}))();

const actualBranches = await import('@/data/projects/branches');

mock.module('@/data/projects/hooks', () => ({
  useCanSteerProject: () => mocks.canSteer,
  useProjectById: () => ({ id: 'p1', name: 'funny' }),
}));
// The base-branch picker reads the branches from the data layer: answer them at once.
mock.module('@/data/projects/branches', () => ({
  ...actualBranches,
  projectBranchesQuery: (projectId: string) => ({
    queryKey: ['test-project-branches', projectId],
    queryFn: async () => EMPTY_BRANCHES,
    initialData: EMPTY_BRANCHES,
    staleTime: Infinity,
  }),
}));

mock.module('@/data/factory/hooks', () => ({
  useFactoryTriggers: () => [],
  useFactoryFlowSetup: () => null,
  useFactoryReadiness: () => mocks.readiness,
  useFactorySettings: () => mocks.settings,
  useFactoryLanes: () => [],
  useFactoryFlowDefinition: (_projectId: string, name: string) => ({
    definition: {
      name,
      source: 'built-in',
      path: null,
      yaml: '',
      reviewerSameAsImplementer: mocks.sameReviewer,
    },
    error: null,
  }),
  useFactoryFlowValidation: (_projectId: string, _flow: string, requested: boolean) => ({
    validation: requested ? mocks.validation : undefined,
    error: requested ? mocks.validationError : null,
    loading: false,
    refresh: () => {},
  }),
}));
mock.module('@/data/factory/actions', () => ({
  saveFactorySettings: (input: unknown) => mocks.save(input),
  closeFactoryIncident: (...args: unknown[]) => mocks.closeIncident(...args),
  proposeQueueCi: (...args: unknown[]) => mocks.proposeQueueCi(...args),
}));
mock.module('@/lib/toast-error', () => ({ toastError: mocks.toastError }));
mock.module('@/components/ui/toast', () => ({
  toast: { success: (...args: unknown[]) => mocks.toastSuccess(...args), error: vi.fn() },
}));
mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (_k: string, fallback?: string, vars?: Record<string, unknown>) =>
      (fallback ?? _k).replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars?.[name] ?? '')),
  }),
}));

import { ProjectFactorySetting } from '@/components/general-settings-project/ProjectFactorySetting';
import {
  stageProviders,
  withStageAgent,
} from '@/components/general-settings-project/ProjectFactoryStageAgents';
import { withStepOverride } from '@/components/general-settings-project/ProjectFactoryStepOptions';
import { buildGithubConnection, seedGithubConnection } from '@/data/github-connection/testing';

const configured = (over: Partial<FactorySettings> = {}): FactorySettings => ({
  projectId: 'p1',
  enabled: true,
  // The label rows below are automatic mode's.
  mode: 'automatic',
  label: 'ready-for-agent',
  flowName: 'issue-to-merge',
  maxConcurrent: 2,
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
  updatedAt: '2026-11-16T00:00:00.000Z',
  ...over,
});

/** A user event whose save settles inside act, so the row's re-read of the confirmed value is observed. */
const fireEvent = {
  click: (element: Element) =>
    act(async () => {
      rtlFireEvent.click(element);
    }),
  blur: (element: Element, init?: Parameters<typeof rtlFireEvent.blur>[1]) =>
    act(async () => {
      rtlFireEvent.blur(element, init);
    }),
  change: (element: Element, init?: Parameters<typeof rtlFireEvent.change>[1]) =>
    act(async () => {
      rtlFireEvent.change(element, init);
    }),
};

const pressed = (v: string) =>
  screen.getByTestId(`settings-factory-${v}`).getAttribute('aria-pressed');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.settings = null;
  mocks.canSteer = true;
  mocks.sameReviewer = undefined;
  mocks.validation = undefined;
  mocks.validationError = null;
  mocks.closeIncident.mockImplementation(() => okAsync(configured()));
  mocks.save.mockImplementation((input: Record<string, unknown>) =>
    okAsync({ ...configured(), ...input }),
  );
});

describe('ProjectFactorySetting', () => {
  test('offers to connect GitHub while the project lacks it', async () => {
    seedGithubConnection('p1', buildGithubConnection({ step: 'authorize', connection: null }));
    render(<ProjectFactorySetting projectId="p1" />);
    expect(await screen.findByTestId('github-connect-start')).toBeInTheDocument();
    act(() => seedGithubConnection('p1', buildGithubConnection()));
    expect(screen.queryByTestId('github-connect-notice')).toBeNull();
  });

  test('hidden from a caller who cannot start threads on the project (a viewer)', async () => {
    mocks.canSteer = false;
    mocks.settings = configured();
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.queryByTestId('settings-factory-on')).toBeNull();
  });

  test('is its own settings section, headed "Issue factory"', async () => {
    render(<ProjectFactorySetting projectId="p1" />);
    const section = screen.getByTestId('settings-factory-section');
    expect(section.querySelector('h3')).toHaveTextContent('Issue factory');
    expect(section).toContainElement(screen.getByTestId('settings-factory-on'));
  });

  test('off by default, with no detail rows', async () => {
    render(<ProjectFactorySetting projectId="p1" />);
    expect(pressed('off')).toBe('true');
    expect(screen.queryByTestId('settings-factory-label')).toBeNull();
  });

  test('turning it on saves enabled', async () => {
    render(<ProjectFactorySetting projectId="p1" />);
    await fireEvent.click(screen.getByTestId('settings-factory-on'));
    expect(mocks.save).toHaveBeenCalledWith({ projectId: 'p1', enabled: true });
  });

  test('the switch moves at once, says so when saved, and goes back when refused', async () => {
    let answer!: (settings: unknown) => void;
    mocks.save.mockImplementation(() =>
      ResultAsync.fromSafePromise(new Promise((resolve) => (answer = resolve))),
    );
    render(<ProjectFactorySetting projectId="p1" />);
    rtlFireEvent.click(screen.getByTestId('settings-factory-on'));
    // Shown running before the server answers (it checks the flow first).
    expect(pressed('on')).toBe('true');
    await act(async () => answer({ ...configured(), enabled: true }));
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Factory running');

    mocks.toastSuccess.mockClear();
    mocks.save.mockImplementation(() =>
      errAsync({ type: 'CONFLICT', message: 'The flow is not ready' }),
    );
    rtlFireEvent.click(screen.getByTestId('settings-factory-on'));
    await waitFor(() => expect(pressed('off')).toBe('true'));
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalled();
  });

  test('enabled shows the detail rows with their values', async () => {
    mocks.settings = configured({ label: 'bug', maxConcurrent: 4 });
    render(<ProjectFactorySetting projectId="p1" />);
    expect(pressed('on')).toBe('true');
    expect(screen.getByTestId('settings-factory-label')).toHaveValue('bug');
    expect(screen.getByTestId('settings-factory-concurrency')).toHaveValue(4);
  });

  test('editing the label saves it, carrying the enabled flag', async () => {
    mocks.settings = configured();
    render(<ProjectFactorySetting projectId="p1" />);
    const input = screen.getByTestId('settings-factory-label');
    await fireEvent.blur(input, { target: { value: 'needs-agent' } });
    expect(mocks.save).toHaveBeenCalledWith({
      projectId: 'p1',
      enabled: true,
      label: 'needs-agent',
    });
  });

  test('an out-of-range concurrency is not saved', async () => {
    mocks.settings = configured();
    render(<ProjectFactorySetting projectId="p1" />);
    await fireEvent.blur(screen.getByTestId('settings-factory-concurrency'), {
      target: { value: '99' },
    });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  // Issue #799.
  test('the 5-hour usage threshold is shown and saved', async () => {
    mocks.settings = configured({ usageHoldPercent: 85 });
    render(<ProjectFactorySetting projectId="p1" />);
    const input = screen.getByTestId('settings-factory-usage-hold');
    expect(input).toHaveValue(85);
    await fireEvent.blur(input, { target: { value: '70' } });
    expect(mocks.save).toHaveBeenCalledWith({
      projectId: 'p1',
      enabled: true,
      usageHoldPercent: 70,
    });
  });

  test.each(['0', '101', '50.5', ''])('a threshold of "%s" is not saved', async (value) => {
    mocks.settings = configured();
    render(<ProjectFactorySetting projectId="p1" />);
    await fireEvent.blur(screen.getByTestId('settings-factory-usage-hold'), { target: { value } });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  test('the usage hold is a notice, not a problem of the factory', async () => {
    mocks.settings = configured({
      blockedReason: `${USAGE_HOLD_REASON} is at 95 %.`,
      usageHold: { utilization: 95, threshold: 90, resetsAt: null },
    });
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-account-usage')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-factory-blocked')).toBeNull();
  });

  test('a refused save shows the error and puts the saved value back in the input', async () => {
    mocks.settings = configured({ label: 'ready-for-agent' });
    mocks.save.mockImplementation(() =>
      errAsync({ type: 'FORBIDDEN', message: 'Running an issue factory needs contributor access' }),
    );
    render(<ProjectFactorySetting projectId="p1" />);
    const input = screen.getByTestId('settings-factory-label');
    await fireEvent.change(input, { target: { value: 'rejected' } });
    await fireEvent.blur(input);

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId('settings-factory-label')).toHaveValue('ready-for-agent'),
    );
  });
});

describe('factory blocked reason', () => {
  test('why the factory cannot make progress is shown, and nothing when it can', async () => {
    mocks.settings = configured({ blockedReason: 'Waiting for your runner' });
    const { unmount } = render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-blocked')).toHaveTextContent(
      'Waiting for your runner',
    );
    unmount();
    mocks.settings = configured();
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.queryByTestId('settings-factory-blocked')).toBeNull();
  });
});

// openspec factory-flow-bootstrap, 2.3: enable gate and flow readiness in settings.
describe('enable gate and flow readiness', () => {
  const validFlow = (proofReady: boolean): FactoryFlowValidation => ({
    ok: true,
    name: 'issue-to-merge',
    source: 'built-in',
    commit: null,
    proofReady,
    steps: [],
    agentSteps: [],
    unusedOverrides: [],
    warnings: [],
  });

  test('disables enable with reason and shows Generate configuration when flow is not proof-ready', async () => {
    mocks.validation = validFlow(false);
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-on')).toBeDisabled();
    expect(screen.getByTestId('settings-factory-flow-status')).toHaveTextContent(
      'no regression proof rules',
    );
    expect(screen.getByTestId('factory-generate-config')).toBeInTheDocument();
  });

  test('disables enable with reason and hides Generate configuration when flow is invalid', async () => {
    mocks.validation = {
      ok: false,
      message: 'The flow has 1 problem: permission_mode ask is not allowed',
      problems: [{ step: 'implement', field: 'permission_mode', message: 'not allowed' }],
    };
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-on')).toBeDisabled();
    expect(screen.getByTestId('settings-factory-flow-status')).toHaveTextContent(
      'permission_mode ask is not allowed',
    );
    expect(screen.queryByTestId('factory-generate-config')).toBeNull();
  });

  test('disables enable with reason and hides Generate configuration when flow could not be checked', async () => {
    mocks.validationError = new Error('GitHub App is not installed');
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-on')).toBeDisabled();
    expect(screen.getByTestId('settings-factory-flow-status')).toHaveTextContent(
      'could not be checked',
    );
    expect(screen.getByTestId('settings-factory-flow-status')).toHaveTextContent(
      'GitHub App is not installed',
    );
    expect(screen.queryByTestId('factory-generate-config')).toBeNull();
  });

  test('shows Generate configuration for an already-enabled factory blocked by missing proof rules', async () => {
    mocks.settings = configured({
      enabled: true,
      blockedReason: 'regression proof not configured',
    });
    mocks.validation = validFlow(false);
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-blocked')).toHaveTextContent(
      'regression proof not configured',
    );
    expect(screen.getByTestId('factory-generate-config')).toBeInTheDocument();
  });

  test('shows save refusal message inline when enabling is refused by the server', async () => {
    mocks.validation = validFlow(true);
    mocks.save.mockImplementation(() =>
      errAsync({
        type: 'CONFLICT',
        message: 'The flow has no regression proof rules',
      }),
    );
    render(<ProjectFactorySetting projectId="p1" />);
    await fireEvent.click(screen.getByTestId('settings-factory-on'));
    await waitFor(() =>
      expect(screen.getByTestId('settings-factory-save-error')).toHaveTextContent(
        'The flow has no regression proof rules',
      ),
    );
  });
});

// Change factory-agent-roles: how the factory reviews and merges.
describe('review and merge settings', () => {
  const blur = (testId: string, value: string) =>
    fireEvent.blur(screen.getByTestId(testId), { target: { value } });

  test('hidden while the factory is paused, shown with their values when it runs', async () => {
    mocks.settings = configured({ enabled: false });
    const { unmount } = render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.queryByTestId('settings-factory-automerge-low')).toBeNull();
    unmount();

    mocks.settings = configured({
      autoMerge: 'all',
      sensitivePaths: ['billing/**', 'infra/**'],
      stageLimits: { review: 1 },
    });
    render(<ProjectFactorySetting projectId="p1" />);
    expect(pressed('automerge-all')).toBe('true');
    expect(screen.getByTestId('settings-factory-sensitive-paths')).toHaveValue(
      'billing/**, infra/**',
    );
    expect(screen.getByTestId('settings-factory-limit-review')).toHaveValue(1);
    expect(screen.getByTestId('settings-factory-limit-implement')).toHaveValue(null);
  });

  test('choosing what merges by itself saves it', async () => {
    mocks.settings = configured();
    render(<ProjectFactorySetting projectId="p1" />);
    await fireEvent.click(screen.getByTestId('settings-factory-automerge-all'));
    expect(mocks.save).toHaveBeenCalledWith({ projectId: 'p1', enabled: true, autoMerge: 'all' });
  });

  test('sensitive paths are saved as a list, and an unchanged list is not saved', async () => {
    mocks.settings = configured({ sensitivePaths: ['billing/**'] });
    render(<ProjectFactorySetting projectId="p1" />);
    await blur('settings-factory-sensitive-paths', ' billing/** ');
    expect(mocks.save).not.toHaveBeenCalled();
    await blur('settings-factory-sensitive-paths', 'billing/**, infra/**,, billing/**');
    expect(mocks.save).toHaveBeenCalledWith({
      projectId: 'p1',
      enabled: true,
      sensitivePaths: ['billing/**', 'infra/**'],
    });
  });

  test('the size gate is off by default and hides its line limit until it is on', async () => {
    mocks.settings = configured();
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-size-gate')).not.toBeChecked();
    expect(screen.queryByTestId('settings-factory-max-low-risk-lines')).toBeNull();
    await fireEvent.click(screen.getByTestId('settings-factory-size-gate'));
    expect(mocks.save).toHaveBeenCalledWith({
      projectId: 'p1',
      enabled: true,
      sizeGateEnabled: true,
    });
  });

  test('the size limit is saved when it is a whole number in range', async () => {
    mocks.settings = configured({ sizeGateEnabled: true });
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-max-low-risk-lines')).toHaveValue(400);
    await blur('settings-factory-max-low-risk-lines', '400');
    await blur('settings-factory-max-low-risk-lines', '5');
    await blur('settings-factory-max-low-risk-lines', 'abc');
    expect(mocks.save).not.toHaveBeenCalled();
    await blur('settings-factory-max-low-risk-lines', '800');
    expect(mocks.save).toHaveBeenCalledWith({
      projectId: 'p1',
      enabled: true,
      maxLowRiskLines: 800,
    });
  });

  // openspec factory-approval-survives-integration, 4.4.
  test('the adjustment an approval follows is off by default and saved within its range', async () => {
    mocks.settings = configured();
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-approval-adjust-max-lines')).toHaveValue(0);
    await blur('settings-factory-approval-adjust-max-lines', '0');
    await blur('settings-factory-approval-adjust-max-lines', '201');
    await blur('settings-factory-approval-adjust-max-lines', '');
    await blur('settings-factory-approval-adjust-max-lines', 'abc');
    expect(mocks.save).not.toHaveBeenCalled();
    await blur('settings-factory-approval-adjust-max-lines', '50');
    expect(mocks.save).toHaveBeenCalledWith({
      projectId: 'p1',
      enabled: true,
      approvalAdjustMaxLines: 50,
    });
  });

  test('the globs left out of the size are saved as a list', async () => {
    mocks.settings = configured();
    render(<ProjectFactorySetting projectId="p1" />);
    await blur('settings-factory-size-ignored-paths', '**/generated/**, , **/generated/**');
    expect(mocks.save).toHaveBeenCalledWith({
      projectId: 'p1',
      enabled: true,
      sizeIgnoredPaths: ['**/generated/**'],
    });
  });

  test('a stage limit is saved with the other limits; emptying it removes it', async () => {
    mocks.settings = configured({ stageLimits: { implement: 3 } });
    render(<ProjectFactorySetting projectId="p1" />);
    await blur('settings-factory-limit-review', '1');
    expect(mocks.save).toHaveBeenCalledWith({
      projectId: 'p1',
      enabled: true,
      stageLimits: { implement: 3, review: 1 },
    });
    mocks.save.mockClear();
    await blur('settings-factory-limit-implement', '');
    expect(mocks.save).toHaveBeenCalledWith({ projectId: 'p1', enabled: true, stageLimits: {} });
  });

  test('an out-of-range or unchanged stage limit is not saved, and merge has no input', async () => {
    mocks.settings = configured({ stageLimits: { review: 2 } });
    render(<ProjectFactorySetting projectId="p1" />);
    await blur('settings-factory-limit-review', '0');
    await blur('settings-factory-limit-review', '99');
    await blur('settings-factory-limit-review', '2');
    expect(mocks.save).not.toHaveBeenCalled();
    expect(screen.queryByTestId('settings-factory-limit-merge')).toBeNull();
  });

  // openspec factory-integration 5.2: stacked pull requests.
  test('choosing to stack on blockers in progress saves it', async () => {
    mocks.settings = configured();
    render(<ProjectFactorySetting projectId="p1" />);
    await fireEvent.click(screen.getByTestId('settings-factory-dependencies-stack'));
    expect(mocks.save).toHaveBeenCalledWith({
      projectId: 'p1',
      enabled: true,
      dependencies: 'stack',
    });
  });

  // openspec factory-integration 6.1: how the repository merges, and why.
  test('a repository that cannot batch says why and what to change', async () => {
    mocks.settings = configured();
    mocks.readiness = {
      mode: 'serial',
      queueCi: false,
      mergeQueueRequired: false,
      upToDateRequired: null,
      mergeDriver: null,
      medianCiMs: null,
      batchWaitMs: 60_000,
      reasons: ["CI does not run on the merge queue's branches"],
      advice: [],
    };
    mocks.proposeQueueCi.mockReturnValue(
      okAsync({ issueNumber: 77, url: 'https://github.com/o/r/issues/77', queued: true }),
    );
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-readiness-mode')).toHaveTextContent(
      'Pull requests merge one at a time:',
    );
    expect(screen.getByTestId('settings-factory-readiness')).toHaveTextContent(
      "CI does not run on the merge queue's branches",
    );
    expect(screen.getByTestId('settings-factory-readiness-driver')).toHaveTextContent(
      'known after the first integration',
    );
    expect(screen.queryByTestId('settings-factory-readiness-ci-time')).toBeNull();
    // The CI trigger is offered as a factory run, never as an edit made here.
    await fireEvent.click(screen.getByTestId('settings-factory-propose-queue-ci'));
    expect(mocks.proposeQueueCi).toHaveBeenCalledWith('p1');
    mocks.readiness = undefined;
  });

  test('a batching repository shows its merge driver, CI time against the wait, and advice', async () => {
    mocks.settings = configured();
    mocks.readiness = {
      mode: 'batches',
      queueCi: true,
      mergeQueueRequired: false,
      upToDateRequired: false,
      mergeDriver: 'git',
      medianCiMs: 240_000,
      batchWaitMs: 600_000,
      reasons: [],
      advice: ['install weave'],
    };
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-readiness-driver')).toHaveTextContent("git's own");
    expect(screen.getByTestId('settings-factory-readiness-ci-time')).toHaveTextContent(
      'CI on a batch takes 4m 0s (median); the batch wait is 10m 0s',
    );
    expect(screen.getByTestId('settings-factory-readiness-advice')).toHaveTextContent(
      'install weave',
    );
    expect(screen.queryByTestId('settings-factory-propose-queue-ci')).toBeNull();
    mocks.readiness = undefined;
  });

  // openspec factory-integration 4.6: the merge queue's batches.
  test('the batch size and wait are saved together; out of range or unchanged, nothing is saved', async () => {
    mocks.settings = configured({ batch: { size: 5, waitSeconds: 60 } });
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-batch-size')).toHaveValue(5);
    expect(screen.getByTestId('settings-factory-batch-wait')).toHaveValue(60);
    await blur('settings-factory-batch-size', '3');
    expect(mocks.save).toHaveBeenCalledWith({
      projectId: 'p1',
      enabled: true,
      batch: { size: 3, waitSeconds: 60 },
    });
    mocks.save.mockClear();
    await blur('settings-factory-batch-wait', '0');
    expect(mocks.save).toHaveBeenCalledWith({
      projectId: 'p1',
      enabled: true,
      batch: { size: 5, waitSeconds: 0 },
    });
    mocks.save.mockClear();
    await blur('settings-factory-batch-size', '0');
    await blur('settings-factory-batch-size', '11');
    await blur('settings-factory-batch-wait', '601');
    await blur('settings-factory-batch-wait', '60');
    expect(mocks.save).not.toHaveBeenCalled();
  });

  test('a reviewer on the same model as the implementer is called out; a different one is not', async () => {
    mocks.settings = configured();
    mocks.sameReviewer = true;
    const { unmount } = render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-same-reviewer')).toHaveTextContent(
      'same provider and model',
    );
    unmount();

    mocks.sameReviewer = false;
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.queryByTestId('settings-factory-same-reviewer')).toBeNull();
  });
});

// Change factory-agent-roles, D10: a broken base branch pauses the factory.
describe('an incident', () => {
  const incident = (over: Record<string, unknown> = {}) => ({
    id: 'i1',
    repo: 'o/r',
    baseBranch: 'main',
    state: 'reported' as const,
    redSha: 'abc123',
    openedAt: '2026-11-22T12:00:00.000Z',
    closedAt: null,
    candidates: [],
    result: null,
    ...over,
  });

  test('is shown with what the factory found, in place of the plain reason', async () => {
    mocks.settings = configured({
      blockedReason: 'Incident: the base branch main of o/r is red',
      incident: incident({
        result: {
          decision: 'revert',
          reason: 'It removed the helper.',
          culpritPrUrl: 'https://github.com/o/r/pull/113',
          revertPrUrl: 'https://github.com/o/r/pull/900',
        },
      }),
    });
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-incident')).toHaveTextContent(
      'The base branch main of o/r is red after a factory merge',
    );
    expect(screen.getByTestId('settings-factory-incident-culprit')).toHaveAttribute(
      'href',
      'https://github.com/o/r/pull/113',
    );
    expect(screen.getByTestId('settings-factory-incident-revert')).toHaveAttribute(
      'href',
      'https://github.com/o/r/pull/900',
    );
    expect(screen.queryByTestId('settings-factory-blocked')).toBeNull();
  });

  test('says so while the factory is still looking, and when it could not name a merge', async () => {
    mocks.settings = configured({ incident: incident({ state: 'investigating' }) });
    const { unmount } = render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-incident')).toHaveTextContent(
      'looking for the merge that broke it',
    );
    unmount();

    mocks.settings = configured({
      incident: incident({ result: { decision: 'unknown', reason: 'The test is flaky.' } }),
    });
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-incident-finding')).toHaveTextContent(
      'could not name the merge that broke it: The test is flaky.',
    );
  });

  // openspec factory-flaky-base-recheck.
  test('a re-check new issues wait for names its checks, and can be closed', () => {
    mocks.settings = configured({
      blockedReason: 'The base branch main of o/r is being checked again (test)',
      incident: incident({
        state: 'confirming',
        recheck: { checks: ['test', 'build'], holds: true },
      }),
    });
    render(<ProjectFactorySetting projectId="p1" />);
    const banner = screen.getByTestId('settings-factory-incident');
    expect(banner).toHaveTextContent('test, build');
    expect(banner).toHaveTextContent('No new issue starts until the re-run ends');
    expect(screen.getByTestId('settings-factory-incident-close')).toBeTruthy();
    expect(screen.queryByTestId('settings-factory-blocked')).toBeNull();
  });

  test('a re-check the factory works through has nothing to close and hides no other reason', () => {
    mocks.settings = configured({
      blockedReason: 'The runner is offline',
      incident: incident({ state: 'confirming', recheck: { checks: ['test'], holds: false } }),
    });
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-incident-recheck')).toHaveTextContent(
      'the factory keeps working',
    );
    expect(screen.queryByTestId('settings-factory-incident-close')).toBeNull();
    expect(screen.getByTestId('settings-factory-blocked')).toHaveTextContent(
      'The runner is offline',
    );
  });

  test('a member closes it, and a refusal is shown', async () => {
    mocks.settings = configured({ incident: incident() });
    render(<ProjectFactorySetting projectId="p1" />);
    await fireEvent.click(screen.getByTestId('settings-factory-incident-close'));
    expect(mocks.closeIncident).toHaveBeenCalledWith('p1');

    mocks.closeIncident.mockImplementation(() =>
      errAsync({ type: 'NOT_FOUND', message: 'No incident is open for this factory.' }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('settings-factory-incident-close')).not.toBeDisabled(),
    );
    await fireEvent.click(screen.getByTestId('settings-factory-incident-close'));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled());
  });

  test('without an incident the plain reason shows as before', async () => {
    mocks.settings = configured({ blockedReason: 'The runner is offline', incident: null });
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-blocked')).toHaveTextContent(
      'The runner is offline',
    );
    expect(screen.queryByTestId('settings-factory-incident')).toBeNull();
  });
});

describe('factory mode', () => {
  test('manual mode hides the label; switching the mode saves it with the enabled flag', async () => {
    mocks.settings = configured({ mode: 'manual' });
    render(<ProjectFactorySetting projectId="p1" />);
    expect(pressed('mode-manual')).toBe('true');
    expect(screen.queryByTestId('settings-factory-label')).toBeNull();

    await fireEvent.click(screen.getByTestId('settings-factory-mode-automatic'));
    expect(mocks.save).toHaveBeenCalledWith({ projectId: 'p1', enabled: true, mode: 'automatic' });
  });

  test('the mode can change while the factory is paused, keeping it paused', async () => {
    mocks.settings = configured({ enabled: false, mode: 'automatic' });
    render(<ProjectFactorySetting projectId="p1" />);

    await fireEvent.click(screen.getByTestId('settings-factory-mode-manual'));

    expect(mocks.save).toHaveBeenCalledWith({ projectId: 'p1', enabled: false, mode: 'manual' });
  });
});

describe('agent step options', () => {
  const agentStep = (stepId: string, over: Record<string, unknown> = {}) => ({
    stepId,
    provider: 'claude',
    model: 'opus',
    effort: null,
    permissionMode: 'autoEdit',
    allowedTools: null,
    disallowedTools: null,
    thread: 'continue' as const,
    overridden: false,
    ...over,
  });

  test('Validate flow shows each problem with its step and field', async () => {
    mocks.settings = configured();
    mocks.validation = {
      ok: false,
      message: 'refused',
      problems: [
        { step: 'implement', field: 'permission_mode', message: 'cannot run unattended' },
        { step: 'flow', field: 'flow', message: 'YAML syntax error at line 3' },
      ],
    };
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.queryByTestId('settings-factory-problems')).toBeNull();
    await fireEvent.click(screen.getByTestId('settings-factory-validate-flow'));
    const problems = screen.getAllByTestId('settings-factory-problem').map((li) => li.textContent);
    expect(problems).toEqual([
      'implement · permission_mode: cannot run unattended',
      'flow: YAML syntax error at line 3',
    ]);
  });

  test('a valid flow lists its agent steps, their options, warnings and unused overrides', async () => {
    mocks.settings = configured({ stepOverrides: { review: { model: 'haiku' } } });
    mocks.validation = {
      ok: true,
      name: 'issue-to-merge',
      source: 'repository',
      commit: 'abc1234def',
      proofReady: true,
      steps: [],
      agentSteps: [
        agentStep('implement', { effort: 'high' }),
        agentStep('advise', { thread: 'new', permissionMode: 'plan', provider: 'codex' }),
      ],
      unusedOverrides: ['review'],
      warnings: ['Step ci.before_retry continues the implementing thread on haiku'],
    };
    render(<ProjectFactorySetting projectId="p1" />);
    await fireEvent.click(screen.getByTestId('settings-factory-validate-flow'));
    expect(screen.getByTestId('settings-factory-flow-source').textContent).toContain('abc1234');
    expect(screen.getByTestId('settings-factory-step-implement-resolved').textContent).toBe(
      'claude · opus · high · autoEdit',
    );
    expect(screen.getByTestId('settings-factory-step-advise-own-thread')).toBeTruthy();
    expect(screen.getByTestId('settings-factory-flow-warning').textContent).toContain('haiku');
    await fireEvent.click(screen.getByTestId('settings-factory-unused-review-remove'));
    expect(mocks.save).toHaveBeenCalledWith({ projectId: 'p1', enabled: true, stepOverrides: {} });
  });

  // openspec factory-stage-agents
  test('every own stage is listed without validating the flow, with what it resolves to', () => {
    mocks.settings = configured({
      stageAgents: { lane_sync: { provider: 'codex' } },
      stageAgentViews: [
        {
          stage: 'comments',
          readOnly: true,
          provider: 'antigravity',
          model: 'default',
          effort: null,
          source: 'project',
          problem: 'Pull request comment triage runs read-only; "antigravity" cannot.',
        },
        {
          stage: 'lane_sync',
          readOnly: false,
          provider: 'codex',
          model: 'gpt-5.6-sol',
          effort: null,
          source: 'factory',
          problem: null,
        },
      ],
    });
    render(<ProjectFactorySetting projectId="p1" />);
    for (const stage of ['triage', 'review', 'comments', 'sentinel', 'lane_sync', 'flow_setup']) {
      expect(screen.getByTestId(`settings-factory-stage-${stage}`)).toBeTruthy();
    }
    expect(screen.getByTestId('settings-factory-stage-comments-read-only')).toBeTruthy();
    expect(screen.queryByTestId('settings-factory-stage-lane_sync-read-only')).toBeNull();
    expect(screen.getByTestId('settings-factory-stage-comments-problem').textContent).toContain(
      'antigravity',
    );
    expect(screen.getByTestId('settings-factory-stage-lane_sync-resolved').textContent).toBe(
      'codex · gpt-5.6-sol (Chosen here)',
    );
    const triageRow = screen.getByTestId('settings-factory-stage-triage');
    expect(triageRow.textContent).toContain('Provider');
    expect(triageRow.textContent).toContain('Model');
    expect(triageRow.textContent).toContain('Effort');
  });

  test('the stage list is shown while the factory is paused', () => {
    mocks.settings = configured({ enabled: false });
    render(<ProjectFactorySetting projectId="p1" />);
    expect(screen.getByTestId('settings-factory-stage-agents')).toBeTruthy();
  });

  test('a read-only stage offers only the providers that can run read-only', () => {
    expect(stageProviders(true).map((p) => p.value)).toEqual(['claude', 'codex']);
    expect(stageProviders(false).map((p) => p.value)).toContain('antigravity');
  });

  test('withStageAgent sets, clears, and drops a model the new provider lacks', () => {
    expect(withStageAgent({}, 'comments', 'provider', 'codex')).toEqual({
      comments: { provider: 'codex' },
    });
    expect(withStageAgent({ sentinel: { model: 'haiku' } }, 'sentinel', 'model', null)).toEqual({});
    expect(
      withStageAgent({ review: { model: 'haiku', effort: 'low' } }, 'review', 'provider', 'codex'),
    ).toEqual({ review: { provider: 'codex', effort: 'low' } });
  });

  test('withStepOverride sets, clears, and drops a model the new provider lacks', async () => {
    expect(withStepOverride({}, 'ci.before_retry', 'model', 'haiku')).toEqual({
      'ci.before_retry': { model: 'haiku' },
    });
    expect(withStepOverride({ a: { model: 'haiku' } }, 'a', 'model', null)).toEqual({});
    expect(
      withStepOverride({ a: { model: 'haiku', effort: 'low' } }, 'a', 'provider', 'codex'),
    ).toEqual({ a: { provider: 'codex', effort: 'low' } });
  });
});
