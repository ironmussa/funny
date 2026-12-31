import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { okAsync, ResultAsync } from 'neverthrow';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';

import type { FactorySettings } from '@/lib/api/factory';

// The issue factory's lanes (openspec factory-lanes): a lane is a label on the
// issue, so choosing one in the send dialog labels the issues before the send.

const addLabels = vi.fn();
const send = vi.fn();
const toastWarning = vi.fn();
const toastLoading = vi.fn((..._args: unknown[]) => 'sending-toast');
const toastDismiss = vi.fn();
mock.module('@/lib/api', () => ({ api: { githubAddIssueLabels: addLabels } }));
mock.module('@/data/factory/hooks', () => ({
  useFactoryFlows: () => [{ name: 'issue-to-merge', source: 'built-in' }],
  useFactoryBlockers: () => [],
  useFactoryLanes: () => [
    {
      id: 'l1',
      name: 'payments',
      label: 'lane:payments',
      branch: 'lane/payments',
      baseBranch: 'develop',
      finishBranch: null,
      state: 'active',
    },
    { id: 'l2', name: 'old', label: 'lane:old', branch: 'lane/old', state: 'finished' },
  ],
  useFactorySettings: () => null,
  useFactorySettingsFailed: () => false,
  useFactoryRunsFailed: () => false,
  useFactoryRuns: () => [],
}));
const saveSettings = vi.fn((..._args: unknown[]) => okAsync(null));
mock.module('@/data/factory/actions', () => ({
  saveFactorySettings: (...args: unknown[]) => saveSettings(...args),
  sendIssuesToFactory: (...args: unknown[]) => send(...args),
  controlFactoryRun: vi.fn(),
  retryFactorySettings: vi.fn(),
}));
mock.module('@/components/ui/toast', () => ({
  toast: {
    success: vi.fn(),
    warning: toastWarning,
    error: vi.fn(),
    loading: toastLoading,
    dismiss: toastDismiss,
  },
}));
// The branch picker searches the project's branches: a button that picks `qa`, showing its value.
mock.module('@/data/hooks', () => ({
  useDataLayer: vi.fn(),
  useDataQuery: () => ({ data: undefined }),
  useDataQueries: () => [],
}));
mock.module('@/components/SearchablePicker', () => ({
  BranchPicker: ({
    selected,
    placeholder,
    onChange,
    testId,
  }: {
    selected: string;
    placeholder?: string;
    onChange: (branch: string) => void;
    testId?: string;
  }) => (
    <button type="button" data-testid={testId} onClick={() => onChange('qa')}>
      {selected || placeholder}
    </button>
  ),
}));
mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string, vars?: Record<string, unknown>) =>
      (typeof fallback === 'string' ? fallback : key).replace(/\{\{(\w+)\}\}/g, (_m, name) =>
        String(vars?.[name] ?? ''),
      ),
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
// Base UI's Select needs layout APIs happy-dom lacks: a native select, under the trigger's test id.
function SelectTrigger(_props: { 'data-testid'?: string; children?: ReactNode }) {
  return null;
}
mock.module('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    children: ReactNode;
  }) => {
    const trigger = Children.toArray(children).find(
      (child): child is ReactElement<{ 'data-testid'?: string }> =>
        isValidElement(child) && child.type === SelectTrigger,
    );
    return (
      <select
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        data-testid={trigger?.props['data-testid']}
      >
        {children}
      </select>
    );
  },
  SelectTrigger,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

const { IssuesFactorySendDialog, issuesInOtherLane, laneNameFrom } =
  await import('@/components/issues/IssueFactoryControls');

const settings: FactorySettings = {
  projectId: 'project-1',
  enabled: true,
  mode: 'manual',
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
  laneLabelPrefix: 'lane:',
  laneBranchPrefix: 'lane/',
  laneFinishBranch: '',
  blockedReason: null,
  updatedAt: '2026-11-16T00:00:00.000Z',
};

function renderDialog(
  labels: Record<number, string[]> = {},
  onSent = vi.fn(),
  over: Partial<FactorySettings> = {},
  onOpenChange: (open: boolean) => void = () => {},
) {
  render(
    <IssuesFactorySendDialog
      open
      onOpenChange={onOpenChange}
      projectId="project-1"
      settings={{ ...settings, ...over }}
      selected={[1, 2]}
      labelsOf={(n) => labels[n] ?? []}
      onSent={onSent}
    />,
  );
  return onSent;
}

describe('IssuesFactorySendDialog lanes', () => {
  beforeEach(() => {
    addLabels.mockReset();
    send.mockReset();
    saveSettings.mockClear();
    toastWarning.mockReset();
    toastLoading.mockClear();
    toastDismiss.mockClear();
    send.mockImplementation((_p: string, issues: number[]) =>
      okAsync({ accepted: issues, refused: [] }),
    );
  });

  test('offers the active lanes only', () => {
    renderDialog();
    const lane = screen.getByTestId('issues-factory-lane');
    expect(lane).toHaveTextContent('payments');
    expect(lane).not.toHaveTextContent('old');
  });

  test('without a lane the issues are sent as their labels say', async () => {
    renderDialog();
    fireEvent.click(screen.getByTestId('issues-factory-send'));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith('project-1', [1, 2], 'issue-to-merge', undefined),
    );
    expect(addLabels).not.toHaveBeenCalled();
  });

  // Regression: the dialog stayed open with no sign of progress while the
  // server checked every issue on GitHub.
  test('closes at once and shows a toast until the factory answers', async () => {
    let answer: (value: { accepted: number[]; refused: never[] }) => void = () => {};
    send.mockImplementation(() =>
      ResultAsync.fromSafePromise(new Promise((resolve) => (answer = resolve))),
    );
    const onOpenChange = vi.fn();
    const onSent = renderDialog({}, vi.fn(), {}, onOpenChange);
    fireEvent.click(screen.getByTestId('issues-factory-send'));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(toastLoading).toHaveBeenCalledTimes(1);
    expect(toastDismiss).not.toHaveBeenCalled();

    await waitFor(() => expect(send).toHaveBeenCalled());
    answer({ accepted: [1, 2], refused: [] });
    await waitFor(() => expect(onSent).toHaveBeenCalledWith([1, 2]));
    expect(toastDismiss).toHaveBeenCalledWith('sending-toast');
  });

  test('a lane labels the issues first, and an issue GitHub did not label is not sent', async () => {
    addLabels.mockReturnValue(
      okAsync({ labeled: [1], failed: [{ issueNumber: 2, message: '#2: refused' }] }),
    );
    const onSent = renderDialog();
    fireEvent.change(screen.getByTestId('issues-factory-lane'), {
      target: { value: 'payments' },
    });
    expect(screen.getByTestId('issues-factory-summary')).toHaveTextContent('lane/payments');
    fireEvent.click(screen.getByTestId('issues-factory-send'));

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith('project-1', [1], 'issue-to-merge', undefined),
    );
    expect(addLabels).toHaveBeenCalledWith('project-1', [1, 2], ['lane:payments']);
    expect(toastWarning).toHaveBeenCalledWith(expect.stringContaining('#2: refused'));
    expect(onSent).toHaveBeenCalledWith([1]);
  });

  test('a new lane needs a valid name before the send', () => {
    renderDialog();
    fireEvent.change(screen.getByTestId('issues-factory-lane'), {
      target: { value: '__new__' },
    });
    expect(screen.getByTestId('issues-factory-send')).toBeDisabled();
    fireEvent.change(screen.getByTestId('issues-factory-lane-name'), {
      target: { value: 'bad name' },
    });
    expect(screen.getByTestId('issues-factory-lane-invalid')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('issues-factory-lane-name'), {
      target: { value: 'Billing' },
    });
    expect(screen.getByTestId('issues-factory-send')).toBeEnabled();
    expect(screen.getByTestId('issues-factory-summary')).toHaveTextContent('lane:billing');
  });

  test('without a lane, shows the branch the pull requests merge into', () => {
    renderDialog({}, vi.fn(), { baseBranch: 'qa' });
    expect(screen.getByTestId('issues-factory-route-base')).toHaveTextContent('Merge into');
    expect(screen.getByTestId('issues-factory-route-base')).toHaveTextContent('qa');
    expect(screen.queryByTestId('issues-factory-route-finish')).toBeNull();
  });

  test('the lane choice says how the issues are delivered', () => {
    renderDialog();
    const lane = screen.getByTestId('issues-factory-lane');
    expect(lane).toHaveTextContent('one pull request per issue');
    expect(screen.queryByTestId('issues-factory-lane-delivery')).toBeNull();
    fireEvent.change(lane, { target: { value: 'payments' } });
    expect(screen.getByTestId('issues-factory-lane-delivery')).toHaveTextContent(
      'one pull request when the lane is finished',
    );
  });

  test('without a "Merge into" branch, says the repository default', () => {
    renderDialog();
    expect(screen.getByTestId('issues-factory-route-base')).toHaveTextContent('Repository default');
  });

  test('an existing lane shows the branches it was created with, not pickers', () => {
    renderDialog({}, vi.fn(), { baseBranch: 'master', laneFinishBranch: 'qa' });
    fireEvent.change(screen.getByTestId('issues-factory-lane'), {
      target: { value: 'payments' },
    });
    expect(screen.getByTestId('issues-factory-route-base')).toHaveTextContent('develop');
    expect(screen.getByTestId('issues-factory-route-finish')).toHaveTextContent('qa');
    expect(screen.queryByTestId('issues-factory-route-base-picker')).toBeNull();
    expect(screen.queryByTestId('issues-factory-route-finish-picker')).toBeNull();
  });

  test('a new lane without "Finish into" lands on "Starts from"', () => {
    renderDialog({}, vi.fn(), { baseBranch: 'master' });
    fireEvent.change(screen.getByTestId('issues-factory-lane'), {
      target: { value: '__new__' },
    });
    fireEvent.change(screen.getByTestId('issues-factory-lane-name'), {
      target: { value: 'billing' },
    });
    expect(screen.getByTestId('issues-factory-route-finish')).toHaveTextContent(
      'Same as Starts from',
    );
  });

  test('a branch chosen without a lane goes with the send, not to the settings', async () => {
    renderDialog({}, vi.fn(), { baseBranch: 'master' });
    fireEvent.click(screen.getByTestId('issues-factory-route-base-picker'));
    expect(screen.getByTestId('issues-factory-route-base')).toHaveTextContent('qa');
    fireEvent.click(screen.getByTestId('issues-factory-send'));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith('project-1', [1, 2], 'issue-to-merge', {
        baseBranch: 'qa',
      }),
    );
    expect(saveSettings).not.toHaveBeenCalled();
  });

  test('without a lane, a branch to start from goes with the send and the summary says what it carries', async () => {
    renderDialog({}, vi.fn(), { baseBranch: 'master' });
    expect(screen.getByTestId('issues-factory-route-start')).toHaveTextContent(
      'Same as Merge into',
    );
    fireEvent.click(screen.getByTestId('issues-factory-route-start-picker'));
    const summary = screen.getByTestId('issues-factory-summary');
    expect(summary).toHaveTextContent('created from qa');
    expect(summary).toHaveTextContent('goes into master');
    expect(summary).toHaveTextContent('carries everything qa has and master lacks');
    fireEvent.click(screen.getByTestId('issues-factory-send'));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith('project-1', [1, 2], 'issue-to-merge', {
        startBranch: 'qa',
      }),
    );
  });

  test('the rows read as the route: flow, where it starts, the lane, where it lands', () => {
    renderDialog({}, vi.fn(), { baseBranch: 'master' });
    const order = ['flow', 'route-start-picker', 'lane', 'route-base-picker'].map((id) =>
      screen.getByTestId(`issues-factory-${id}`),
    );
    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  test("stacking is chosen for this send alone, starting as the factory's setting", async () => {
    renderDialog();
    const stack = screen.getByTestId('issues-factory-blockers-stack');
    expect(screen.getByTestId('issues-factory-blockers-wait')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(stack);
    expect(screen.getByTestId('issues-factory-blockers-hint')).toHaveTextContent(
      'or the one issue whose files it shares',
    );
    fireEvent.click(screen.getByTestId('issues-factory-send'));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith('project-1', [1, 2], 'issue-to-merge', {
        dependencies: 'stack',
      }),
    );
    expect(saveSettings).not.toHaveBeenCalled();
  });

  test('a lane that exists still takes the stacking choice of the send', async () => {
    addLabels.mockReturnValue(okAsync({ labeled: [1, 2], failed: [] }));
    renderDialog();
    fireEvent.change(screen.getByTestId('issues-factory-lane'), {
      target: { value: 'payments' },
    });
    fireEvent.click(screen.getByTestId('issues-factory-blockers-stack'));
    fireEvent.click(screen.getByTestId('issues-factory-send'));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith('project-1', [1, 2], 'issue-to-merge', {
        dependencies: 'stack',
      }),
    );
  });

  test('a lane has no branch to start from of its own send', () => {
    renderDialog({}, vi.fn(), { baseBranch: 'master' });
    fireEvent.change(screen.getByTestId('issues-factory-lane'), {
      target: { value: 'payments' },
    });
    expect(screen.queryByTestId('issues-factory-route-start')).toBeNull();
  });

  test('the branches of a new lane go with the send that makes it', async () => {
    addLabels.mockReturnValue(okAsync({ labeled: [1, 2], failed: [] }));
    renderDialog({}, vi.fn(), { baseBranch: 'master' });
    fireEvent.change(screen.getByTestId('issues-factory-lane'), {
      target: { value: '__new__' },
    });
    fireEvent.change(screen.getByTestId('issues-factory-lane-name'), {
      target: { value: 'billing' },
    });
    fireEvent.click(screen.getByTestId('issues-factory-route-finish-picker'));
    fireEvent.click(screen.getByTestId('issues-factory-send'));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith('project-1', [1, 2], 'issue-to-merge', {
        lane: { name: 'billing', baseBranch: undefined, finishBranch: 'qa' },
      }),
    );
    expect(saveSettings).not.toHaveBeenCalled();
  });

  test('the summary says, with the chosen branches, what the send will do', () => {
    renderDialog({}, vi.fn(), { baseBranch: 'master' });
    const summary = () => screen.getByTestId('issues-factory-summary');
    expect(summary()).toHaveTextContent('A pull request from that branch goes into master.');

    fireEvent.change(screen.getByTestId('issues-factory-lane'), {
      target: { value: '__new__' },
    });
    // No summary of a lane that has no valid name yet.
    expect(screen.queryByTestId('issues-factory-summary')).toBeNull();
    fireEvent.change(screen.getByTestId('issues-factory-lane-name'), {
      target: { value: 'billing' },
    });
    fireEvent.click(screen.getByTestId('issues-factory-route-finish-picker'));
    expect(summary()).toHaveTextContent('The lane branch lane/billing is created from master');
    expect(summary()).toHaveTextContent('from lane/billing into qa');
    expect(summary()).not.toHaveTextContent('only to the issues you send now');
    // Branches and the lane label show as chips, not as plain words in the sentence.
    expect(within(summary()).getByTestId('issues-factory-summary-label')).toHaveTextContent(
      'lane:billing',
    );
    expect(
      within(summary()).getAllByTestId('issues-factory-summary-lane-branch')[0],
    ).toHaveTextContent('lane/billing');
    expect(within(summary()).getAllByTestId('issues-factory-summary-base')[0]).toHaveTextContent(
      'master',
    );
    expect(within(summary()).getByTestId('issues-factory-summary-finish')).toHaveTextContent('qa');
  });

  test('the repository default stays a phrase in the summary, not a branch chip', () => {
    renderDialog();
    const summary = screen.getByTestId('issues-factory-summary');
    expect(within(summary).queryByTestId('issues-factory-summary-base')).toBeNull();
  });

  test('warns about an issue already in another lane', () => {
    renderDialog({ 2: ['bug', 'Lane:Search'] });
    fireEvent.change(screen.getByTestId('issues-factory-lane'), {
      target: { value: 'payments' },
    });
    expect(screen.getByTestId('issues-factory-lane-conflict')).toHaveTextContent(
      '#2 (Lane:Search)',
    );
  });
});

describe('lane helpers', () => {
  test('laneNameFrom lower-cases a usable name and refuses the rest', () => {
    expect(laneNameFrom(' Payments ')).toBe('payments');
    expect(laneNameFrom('a.b_c-1')).toBe('a.b_c-1');
    expect(laneNameFrom('two words')).toBeNull();
    expect(laneNameFrom('a..b')).toBeNull();
    expect(laneNameFrom('-x')).toBeNull();
    expect(laneNameFrom('')).toBeNull();
  });

  test('issuesInOtherLane ignores the chosen lane and labels without the prefix', () => {
    const labels: Record<number, string[]> = { 1: ['lane:payments'], 2: ['lane:x'], 3: ['bug'] };
    expect(issuesInOtherLane([1, 2, 3], (n) => labels[n] ?? [], 'lane:', 'LANE:payments')).toEqual([
      { issue: 2, label: 'lane:x' },
    ]);
  });
});
