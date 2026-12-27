import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { ActionRun } from '@funny/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { FactoryStepperList } from '@/components/factory-board/FactoryStepperList';
import { factoryRunDependencies } from '@/components/factory-board/run-dependencies';
import { TooltipProvider } from '@/components/ui/tooltip';
import { buildFactoryRun } from '@/data/factory/testing';
import type { FactoryQueueRun } from '@/lib/api/factory';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { renderWithProviders } from '../helpers/render';

const githubActionRuns = vi.fn();
mock.module('@/lib/api/github', () => ({ githubApi: { githubActionRuns } }));
const { FactoryPhasesBoard } = await import('@/components/factory-board/FactoryPhasesBoard');

const noRuns = { runs: [], total_count: 0, hasMore: false };
beforeEach(() => {
  installTestDataLayer();
  githubActionRuns.mockReset();
  githubActionRuns.mockReturnValue(okAsync(noRuns));
});
afterEach(() => resetTestDataLayer());

const at = (hours: number) => new Date(Date.UTC(2026, 11, 10) - hours * 3600_000).toISOString();
const run = (id: string, over: Partial<FactoryQueueRun>): FactoryQueueRun => ({
  ...buildFactoryRun({ id, issueNumber: 1, flowSteps: [], startedAt: at(20), ...over }),
  projectId: 'p1',
});

function renderBoard(runs: FactoryQueueRun[]) {
  renderWithProviders(
    <TooltipProvider>
      <FactoryPhasesBoard
        runs={runs}
        projectNameById={new Map([['p1', 'acme/app']])}
        now={Date.UTC(2026, 11, 10)}
        onSelect={() => {}}
        dependencies={factoryRunDependencies(runs)}
      />
    </TooltipProvider>,
  );
}

describe('the phases board cards', () => {
  test("show the project's icon and a dot of the thread rows' size", () => {
    renderBoard([run('r1', { state: 'failed', completedAt: at(3) })]);
    expect(screen.getByTestId('factory-phases-project-r1')).toHaveTextContent('acme/app');
    expect(screen.getByTestId('factory-board-dot-r1')).toHaveClass('size-1.5');
  });

  test('a run waiting for the one it is stacked on says so, and nothing on its row pulses', () => {
    const stacked = run('stacked', {
      state: 'waiting_ci',
      currentStep: 'ci',
      completedAt: null,
      activeWait: { kind: 'blocker', issue: 772 },
    });
    renderBoard([stacked]);
    expect(screen.getByTestId('factory-phases-attention-stacked')).toHaveTextContent(
      'Waiting for #772 to merge',
    );
    renderWithProviders(
      <TooltipProvider>
        <FactoryStepperList
          runs={[stacked]}
          projectNameById={new Map([['p1', 'acme/app']])}
          now={Date.UTC(2026, 11, 10)}
          onSelect={() => {}}
        />
      </TooltipProvider>,
    );
    const row = screen.getByTestId('factory-stepper-row-stacked');
    expect(row).toHaveTextContent('Waiting for #772 to merge');
    expect(row.querySelector('.animate-pulse')).toBeNull();
  });

  test('a card names the issues its run waits on, and the ones it holds up', () => {
    const blocker = { kind: 'blocker', issue: 772 } as const;
    renderBoard([
      run('stuck', { issueNumber: 772, state: 'waiting_human', currentStep: 'pull-request' }),
      run('stacked', { issueNumber: 796, state: 'waiting_ci', activeWait: blocker }),
      run('busy', { issueNumber: 679, state: 'working', completedAt: null }),
      run('queued', {
        issueNumber: 680,
        state: 'requested',
        waitReason: { kind: 'paths-overlap', blockers: [679] },
      }),
    ]);
    const note = (id: string) => screen.getByTestId(`factory-phases-deps-${id}`);
    expect(note('queued')).toHaveTextContent('Waiting for #679');
    expect(note('busy')).toHaveTextContent('Holds up #680');
    expect(note('stacked')).toHaveTextContent('Stuck behind #772');
    expect(note('stuck')).toHaveTextContent('Blocks #796');
  });

  test('a run stacked on one that still moves names it once, in its chip', () => {
    renderBoard([
      run('base', { issueNumber: 782, state: 'reviewing', completedAt: null }),
      run('stacked', {
        issueNumber: 724,
        state: 'waiting_ci',
        activeWait: { kind: 'blocker', issue: 782 },
      }),
    ]);
    expect(screen.getByTestId('factory-phases-attention-stacked')).toHaveTextContent('#782');
    expect(screen.queryByTestId('factory-phases-deps-stacked')).toBeNull();
    expect(screen.getByTestId('factory-phases-deps-base')).toHaveTextContent('Holds up #724');
  });

  test('Stopped mixes needs-you and on-hold runs, the latest first', () => {
    renderBoard([
      run('old', { state: 'failed', completedAt: at(9) }),
      run('held', { state: 'on_hold', admittedAt: at(5), completedAt: null }),
      run('new', { state: 'failed', completedAt: at(1) }),
    ]);
    const list = within(screen.getByTestId('factory-phases-list-stopped'));
    expect(
      list.getAllByTestId(/^factory-phases-project-/).map((icon) => icon.dataset.testid),
    ).toEqual([
      'factory-phases-project-new',
      'factory-phases-project-held',
      'factory-phases-project-old',
    ]);
  });

  test('a run held for a merge approval says its change is high risk; another keeps its state', () => {
    const held = { state: 'waiting_human', currentStep: 'merge' } as const;
    renderBoard([
      run('risky', { ...held, flowSteps: ['merge'], controls: ['approve-merge'] }),
      run('other', { ...held, flowSteps: ['merge'], controls: ['retry'] }),
    ]);
    expect(screen.getByTestId('factory-phases-step-risky')).toHaveTextContent('Merge · High risk');
    expect(screen.getByTestId('factory-phases-step-other')).toHaveTextContent(
      'Merge · Waiting for you',
    );
  });

  test('a stopped card says why in its icon, and offers the action that moves it on', () => {
    renderBoard([
      run('queue', {
        state: 'waiting_human',
        currentStep: 'merge',
        flowSteps: ['merge'],
        failureReason: "merge[merge] failed: GitHub's merge queue removed the pull request",
      }),
      run('held', {
        state: 'on_hold',
        completedAt: null,
        hold: { reason: 'needs an upstream fix', at: at(2), userId: 'u1', from: 'failed' },
      }),
      run('asked', {
        state: 'needs_info',
        triage: { decision: 'needs_info', at: at(2), items: ['Which Safari version?'] },
      }),
    ]);
    expect(screen.getByTestId('factory-board-problem-queue')).toHaveAccessibleName('Merge failed');
    expect(screen.getByTestId('factory-board-button-retry-queue')).toBeInTheDocument();
    expect(screen.getByTestId('factory-board-button-release-held')).toBeInTheDocument();
    // A retry would only make triage ask again.
    expect(screen.queryByTestId('factory-board-button-retry-asked')).toBeNull();
    expect(screen.getByTestId('factory-board-problem-asked')).toBeInTheDocument();
  });

  test("a run in GitHub's merge queue shows its CI, and what it waits for", async () => {
    const queued = {
      id: 5,
      name: 'CI',
      display_title: 'the change',
      status: 'in_progress',
      conclusion: null,
      head_branch: 'gh-readonly-queue/master/pr-808-abc123',
      created_at: at(1),
      run_started_at: at(1),
    } as ActionRun;
    githubActionRuns.mockReturnValue(okAsync({ runs: [queued], total_count: 1, hasMore: false }));
    const prUrl = (n: number) => `https://github.com/acme/app/pull/${n}`;
    const merging = { state: 'merging', currentStep: 'merge' } as const;
    renderBoard([
      run('waits', {
        ...merging,
        prUrl: prUrl(808),
        activeWait: { kind: 'merge-queue', position: 1 },
      }),
      run('other', { ...merging, prUrl: prUrl(809) }),
    ]);
    fireEvent.click(await screen.findByTestId('thread-action-runs-indicator-waits'));
    expect(await screen.findByTestId('thread-action-runs-popover-waits')).toHaveTextContent(
      "In GitHub's merge queue · #1",
    );
    expect(screen.queryByTestId('thread-action-runs-indicator-other')).toBeNull();
  });

  test('a moving run has neither the icon nor the button', () => {
    renderBoard([run('r1', { state: 'working', currentStep: 'implement' })]);
    expect(screen.queryByTestId('factory-board-problem-r1')).toBeNull();
    expect(screen.queryByTestId(/^factory-board-button-/)).toBeNull();
  });
});
