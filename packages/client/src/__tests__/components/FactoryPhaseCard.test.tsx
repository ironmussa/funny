import { describe, expect, test } from 'bun:test';

import { screen, within } from '@testing-library/react';

import { FactoryPhasesBoard } from '@/components/factory-board/FactoryPhasesBoard';
import { TooltipProvider } from '@/components/ui/tooltip';
import { buildFactoryRun } from '@/data/factory/testing';
import type { FactoryQueueRun } from '@/lib/api/factory';

import { renderWithProviders } from '../helpers/render';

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
});
