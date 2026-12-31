import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { AutomationRun } from '@funny/shared';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';

import { MessageContent } from '@/components/thread/MessageContent';
import { seedAutomations } from '@/data/automations/testing';
import { factoryRunsQuery } from '@/data/factory/queries';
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
    // A dismissed finding is a row like a proposal's: its title shows before it is opened.
    const dismissed = screen.getByTestId('issue-answer-dismissed-0');
    expect(dismissed).toHaveTextContent('bench.test.ts');
    expect(screen.getByText('Dismissed')).toBeInTheDocument();
    expect(screen.queryByText('runs 3')).toBeNull();
    fireEvent.click(dismissed);
    expect(await screen.findByText('runs 3')).toBeInTheDocument();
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

    test('a paused factory cannot be sent to, and still shows where its issues are', async () => {
      seedProject();
      seedFactorySettings('p1', factorySettings({ projectId: 'p1', enabled: false }));
      show(opened);
      expect(await screen.findByTestId('issue-answer-send-factory-8')).toBeDisabled();
      act(() => {
        seedFactoryRuns('p1', [buildFactoryRun({ issueNumber: 8, state: 'working' })]);
      });
      expect(await screen.findByTestId('issue-factory-status-8')).toBeInTheDocument();
    });

    // Regression: with the run list unread, an issue in the factory offered "Send to factory".
    describe('when the runs cannot be read', () => {
      const failRuns = async () => {
        const { queryClient } = getDataLayer();
        const { queryKey } = factoryRunsQuery('p1');
        queryClient.removeQueries({ queryKey });
        await queryClient
          .fetchQuery({ queryKey, queryFn: () => Promise.reject(new Error('400')) })
          .catch(() => {});
      };

      test('says so instead of offering to send', async () => {
        seedProject();
        seedFactorySettings('p1', factorySettings({ projectId: 'p1' }));
        await failRuns();
        show(opened);
        expect(await screen.findByTestId('issue-answer-factory-unread-8')).toBeInTheDocument();
        expect(screen.getByTestId('issue-answer-factory-retry-8')).toBeInTheDocument();
        expect(screen.queryByTestId('issue-answer-send-factory-8')).toBeNull();
      });

      test('says nothing in a project with no factory', async () => {
        seedProject();
        await failRuns();
        show(opened);
        expect(await screen.findByTestId('issue-answer-send-factory-8')).toBeDisabled();
        expect(screen.queryByTestId('issue-answer-factory-unread-8')).toBeNull();
      });
    });

    describe('with several issues', () => {
      const both = {
        issues: [
          { number: 7, url: 'https://github.com/o/r/issues/7', findings: 2, findingIds: ['f1'] },
          opened.issues[0],
        ],
      };
      const seedBoth = (state: 'open' | 'closed' = 'open') => {
        seedProject();
        seedFactorySettings('p1', factorySettings({ projectId: 'p1' }));
        getDataLayer().queryClient.setQueryData(githubItemQuery('p1', 7).queryKey, {
          kind: 'issue',
          number: 7,
          title: 'Skipped tests',
          state,
          url: both.issues[0].url,
        });
      };

      test('one button sends them all', async () => {
        seedBoth();
        show(both);
        const button = await screen.findByTestId('issue-answer-send-all');
        expect(button).toHaveTextContent('(2)');
        fireEvent.click(button);
        expect(await screen.findByTestId('issues-factory-dialog')).toHaveTextContent('#7, #8');
      });

      test.each([
        ['one is closed', () => seedBoth('closed')],
        [
          'the factory works on one',
          () => {
            seedBoth();
            seedFactoryRuns('p1', [buildFactoryRun({ issueNumber: 7, state: 'working' })]);
          },
        ],
        [
          'the factory is paused',
          () => {
            seedBoth();
            seedFactorySettings('p1', factorySettings({ projectId: 'p1', enabled: false }));
          },
        ],
      ])('there is no such button when %s', async (_name, seed) => {
        seed();
        show(both);
        await screen.findByTestId('issue-answer-send-factory-8');
        expect(screen.queryByTestId('issue-answer-send-all')).toBeNull();
      });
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
