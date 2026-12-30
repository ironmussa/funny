import { afterEach, beforeEach, describe, expect, spyOn, test, vi } from 'bun:test';

import type { AutomationRun, InboxItem } from '@funny/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import { MemoryRouter, useLocation } from 'react-router-dom';

import '@/i18n/config';
import { runSolution } from '@/components/automation-recovery/run-solution';
import {
  RunRecoveryCard,
  ThreadRunRecovery,
} from '@/components/automation-recovery/RunRecoveryCard';
import { seedAutomations } from '@/data/automations/testing';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { automationsApi } from '@/lib/api/automations';
import { buildFailedRunPrompt } from '@/lib/continue-thread-prompt';
import { useUIStore } from '@/stores/ui-store';

const solvedBy = { runId: 'later', completedAt: '2026-12-27T07:00:00.000Z' };

function item(run: Partial<AutomationRun>): InboxItem {
  return {
    run: {
      id: 'r1',
      automationId: 'a1',
      threadId: 't1',
      status: 'failed',
      triageStatus: 'pending',
      startedAt: '2026-12-26T07:00:00.000Z',
      ...run,
    },
    automation: { id: 'a1', projectId: 'p1', name: 'Flaky tests' },
  };
}

const Location = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{pathname + search}</output>;
};

function show(run: Partial<AutomationRun>, onContinue?: () => void) {
  const shown = item(run);
  seedAutomations({ inbox: [shown] });
  render(
    <MemoryRouter initialEntries={['/inbox?run=r1']}>
      <RunRecoveryCard item={shown} onContinue={onContinue} />
      <Location />
    </MemoryRouter>,
  );
}

describe('runSolution', () => {
  test.each([
    ['a run from before its cause was stored', {}, false, 'run-again'],
    ['no workspace', { failure: 'workspace' }, false, 'run-again'],
    ['the check', { failure: 'check' }, false, 'edit'],
    ['interrupted, in its thread', { failure: 'interrupted' }, true, 'continue'],
    ['interrupted, elsewhere', { failure: 'interrupted' }, false, 'run-again'],
    ['pending issues', { failure: 'issues', canRetryIssues: true }, false, 'retry-issues'],
    ['issues a later run has', { failure: 'issues' }, false, 'run-again'],
    ['a later good run', { failure: 'issues', canRetryIssues: true, solvedBy }, true, 'solved'],
  ] as const)('%s', (_name, run, canContinue, solution) => {
    expect(runSolution(run, canContinue)).toBe(solution);
  });
});

describe('RunRecoveryCard', () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  beforeEach(() => seedProjects([buildProject({ id: 'p1', name: 'funny' })]));
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    useUIStore.getState().closeSettings();
  });

  test('a run whose check still works opens on its own page', async () => {
    const again = spyOn(automationsApi, 'runAgain').mockImplementation(() =>
      okAsync({ runId: 'r2', inProgress: true }),
    );
    spies.push(again);
    show({ failure: 'runner' });
    fireEvent.click(screen.getByTestId('run-recovery-run-again'));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/inbox?run=r2'));
    expect(again.mock.calls).toEqual([['r1']]);
  });

  test('a failed check opens its automation, and can be run again too', () => {
    show({ failure: 'check' });
    expect(screen.getByTestId('run-recovery-again')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('run-recovery-edit'));
    expect(useUIStore.getState()).toMatchObject({
      settingsOpen: true,
      activeSettingsPage: 'automations',
      settingsAutomation: { id: 'a1', review: false },
    });
  });

  test('a solved run links the run that solved it, and is only left to review', () => {
    show({ solvedBy });
    expect(screen.queryByTestId('run-recovery-again')).toBeNull();
    expect(screen.getByTestId('run-recovery-review')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('run-recovery-solved'));
    expect(screen.getByTestId('location')).toHaveTextContent('/inbox?run=later');
  });

  test('pending issues are asked for again', async () => {
    const retry = spyOn(automationsApi, 'retryRunIssues').mockImplementation(() =>
      okAsync({ ok: true as const }),
    );
    spies.push(retry);
    show({ failure: 'issues', canRetryIssues: true });
    fireEvent.click(screen.getByTestId('run-recovery-retry-issues'));
    await waitFor(() => expect(retry.mock.calls).toEqual([['r1']]));
  });

  test('in its thread, a cut run goes on; a reviewed one shows nothing', () => {
    const onContinue = vi.fn();
    const inThread = (run: Partial<AutomationRun>) => {
      seedAutomations({ inbox: [item(run)] });
      return render(
        <MemoryRouter>
          <ThreadRunRecovery threadId="t1" onContinue={onContinue} />
        </MemoryRouter>,
      );
    };
    const { unmount } = inThread({ failure: 'interrupted' });
    fireEvent.click(screen.getByTestId('run-recovery-continue'));
    expect(onContinue).toHaveBeenCalledTimes(1);
    unmount();
    const { container } = inThread({ failure: 'interrupted', triageStatus: 'reviewed' });
    expect(container).toBeEmptyDOMElement();
  });

  test('the prompt for an agent has the reason and the run', () => {
    expect(buildFailedRunPrompt('Flaky tests', 'The check failed: 2', 'https://f/x')).toBe(
      [
        'The run of the automation "Flaky tests" failed: find out why and fix it.',
        '',
        'What funny says about it:',
        'The check failed: 2',
        '',
        'The run: https://f/x',
      ].join('\n'),
    );
  });
});
