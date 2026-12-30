import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { AutomationRun } from '@funny/shared';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';

import { MessageContent } from '@/components/thread/MessageContent';
import { seedAutomations } from '@/data/automations/testing';
import { buildFactoryRun, seedFactoryRuns, seedFactorySettings } from '@/data/factory/testing';
import { projectRoleQuery } from '@/data/projects/role';
import { githubItemQuery } from '@/data/pull-requests/queries';
import { getDataLayer } from '@/data/runtime';
import { buildThread, seedThreadIndex } from '@/data/threads/testing';
import { ThreadProvider } from '@/stores/thread-context';
import { useUIStore } from '@/stores/ui-store';

import { buildAutomation } from '../helpers/builders-lib';
import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { factorySettings } from '../helpers/factory-settings';
import { renderWithProviders } from '../helpers/render';

const ANSWER = {
  issues: [
    { title: 'Skipped tests', body: 'Remove the **skip**.', findings: ['f1', 'f2'] },
    { title: 'Never run', body: 'Run it.', findings: ['f3'] },
  ],
  dismissed: [{ finding: 'f4', reason: 'A `measurement`.' }],
};
const CONTENT = `Done.\n\n\`\`\`json\n${JSON.stringify(ANSWER, null, 2)}\n\`\`\``;

function show(run: Partial<AutomationRun>) {
  seedAutomations({
    inbox: [
      {
        run: {
          id: 'r1',
          automationId: 'a1',
          threadId: 't1',
          status: 'completed',
          triageStatus: 'pending',
          startedAt: '2026-12-25T00:00:00Z',
          ...run,
        },
        automation: buildAutomation({ id: 'a1' }),
      },
    ],
  });
  renderWithProviders(
    <ThreadProvider threadId="t1">
      <MessageContent content={CONTENT} />
    </ThreadProvider>,
  );
}

describe('IssueAnswerCard', () => {
  beforeEach(() => {
    installTestDataLayer();
  });
  afterEach(() => {
    cleanup();
    resetTestDataLayer();
  });

  test('shows the proposals with the issue opened for each, not their json', async () => {
    const url = 'https://github.com/o/r/issues/8';
    show({
      issues: [{ number: 8, url, findings: 1, findingIds: ['f3'] }],
      dismissed: [
        { id: 'f4', finding: '{"id":"bench.test.ts","runs":3}', reason: 'A measurement.' },
      ],
    });
    const card = await screen.findByTestId('issue-answer-card');
    expect(card.textContent).not.toContain('"findings"');
    const link = await screen.findByTestId('issue-answer-link-8');
    expect(link).toHaveAttribute('href', url);
    // Beside its own proposal, the second one.
    expect(link.closest('div')?.textContent).toContain('Never run');

    fireEvent.click(screen.getByTestId('issue-answer-toggle-0'));
    await waitFor(() => expect(card.querySelector('strong')?.textContent).toBe('skip'));
    fireEvent.click(screen.getByTestId('issue-answer-dismissed'));
    expect(await screen.findByText('bench.test.ts')).toBeInTheDocument();
    expect(screen.getByText('runs 3')).toBeInTheDocument();
    expect(card.textContent).not.toContain('"id"');
    await waitFor(() => expect(card.querySelector('code')?.textContent).toBe('measurement'));
  });

  describe('on an issue it opened', () => {
    const opened = {
      issues: [
        { number: 8, url: 'https://github.com/o/r/issues/8', findings: 1, findingIds: ['f3'] },
      ],
    };
    const seedProject = (role: 'owner' | 'viewer' = 'owner', state: 'open' | 'closed' = 'open') => {
      seedThreadIndex({
        threadsById: { t1: buildThread({ id: 't1', projectId: 'p1', readOnly: true }) },
      });
      const { queryClient } = getDataLayer();
      queryClient.setQueryData(projectRoleQuery('p1').queryKey, role);
      queryClient.setQueryData(githubItemQuery('p1', 8).queryKey, {
        kind: 'issue',
        number: 8,
        title: 'Never run',
        state,
        url: opened.issues[0].url,
      });
      seedFactorySettings('p1', null);
      seedFactoryRuns('p1', []);
    };

    test('continues in a new worktree thread that links back to this one', async () => {
      seedProject();
      show(opened);
      fireEvent.click(await screen.findByTestId('issue-answer-continue-8'));
      const context = useUIStore.getState().newThreadIssueContext;
      expect(context).toMatchObject({ title: 'Never run', worktree: true });
      expect(context?.prompt).toContain('Fix GitHub issue #8: Never run');
      expect(context?.prompt).toContain('https://github.com/o/r/issues/8');
      expect(context?.prompt).toContain('/threads?thread=t1');
      useUIStore.getState().clearIssueContext();
    });

    test('without a factory, the send is there and off', async () => {
      seedProject();
      show(opened);
      expect(await screen.findByTestId('issue-answer-send-factory-8')).toBeDisabled();
    });

    test('with a factory, the send opens the same dialog as the Issues tab', async () => {
      seedProject();
      seedFactorySettings('p1', factorySettings({ projectId: 'p1' }));
      show(opened);
      fireEvent.click(await screen.findByTestId('issue-answer-send-factory-8'));
      expect(await screen.findByTestId('issues-factory-dialog')).toHaveTextContent('#8');
    });

    test('an issue the factory works on shows its state instead of the send', async () => {
      seedProject();
      seedFactoryRuns('p1', [buildFactoryRun({ issueNumber: 8, state: 'working' })]);
      show(opened);
      expect(await screen.findByTestId('issue-factory-status-8')).toBeInTheDocument();
      expect(screen.queryByTestId('issue-answer-send-factory-8')).toBeNull();
    });

    test.each([
      ['a closed issue', 'owner', 'closed'],
      ['who may not start threads in the project', 'viewer', 'open'],
    ] as const)('offers nothing for %s', async (_name, role, state) => {
      seedProject(role, state);
      show(opened);
      await screen.findByTestId('issue-answer-card');
      await waitFor(() => expect(screen.queryByTestId('issue-answer-continue-8')).toBeNull());
      expect(screen.queryByTestId('issue-answer-send-factory-8')).toBeNull();
    });
  });

  test('a failed run says its issues were not opened', async () => {
    show({ status: 'failed' });
    const card = await screen.findByTestId('issue-answer-card');
    await waitFor(() => expect(screen.getAllByText('Not opened')).toHaveLength(2));
    // Red, as every other card of something that failed.
    expect(card).toHaveClass('bg-status-error/5');
  });
});
