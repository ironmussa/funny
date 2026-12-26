import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { AutomationRun } from '@funny/shared';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';

import { MessageContent } from '@/components/thread/MessageContent';
import { seedAutomations } from '@/data/automations/testing';
import { ThreadProvider } from '@/stores/thread-context';

import { buildAutomation } from '../helpers/builders-lib';
import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { renderWithProviders } from '../helpers/render';

const ANSWER = {
  issues: [
    { title: 'Skipped tests', body: 'Remove the **skip**.', findings: ['f1', 'f2'] },
    { title: 'Never run', body: 'Run it.', findings: ['f3'] },
  ],
  dismissed: [{ finding: 'f4', reason: 'A measurement.' }],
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
      dismissed: [{ id: 'f4', finding: 'bench.test.ts', reason: 'A measurement.' }],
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
  });

  test('a failed run says its issues were not opened', async () => {
    show({ status: 'failed' });
    const card = await screen.findByTestId('issue-answer-card');
    await waitFor(() => expect(screen.getAllByText('Not opened')).toHaveLength(2));
    // Red, as every other card of something that failed.
    expect(card.className).toContain('border-destructive');
  });
});
