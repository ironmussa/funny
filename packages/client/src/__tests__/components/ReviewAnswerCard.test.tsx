import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { FactoryReviewVerdict } from '@funny/shared/contracts/factory';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';

import { MessageContent } from '@/components/thread/MessageContent';
import { factoryRunsQuery } from '@/data/factory/queries';
import { buildFactoryRun } from '@/data/factory/testing';
import { getDataLayer } from '@/data/runtime';
import { buildThread } from '@/data/threads/testing';
import { ThreadProvider } from '@/stores/thread-context';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { renderWithProviders } from '../helpers/render';
import { seedThreads } from '../helpers/seed-thread-state';

const SHA = 'c61709ef82898c5690aa9f144f3cf810264faeff';
const ANSWER = {
  sha: SHA,
  verdict: 'pass' as const,
  summary: 'It reaches `failThreadOp`.',
  findings: [
    { severity: 'low' as const, title: 'Nit', detail: 'A **detail**.', path: 'src/a.ts', line: 4 },
    { severity: 'high' as const, title: 'Swallowed error' },
  ],
  criteria: [
    { id: 'C0', status: 'met' as const, evidence: { kind: 'check' as const, name: 'typecheck' } },
    { id: 'C1', status: 'unverified' as const, note: 'Needs a deployment.' },
  ],
};

function show(answer: unknown, review?: FactoryReviewVerdict) {
  seedThreads({ p1: [buildThread({ id: 't1', projectId: 'p1', source: 'factory' })] });
  getDataLayer().queryClient.setQueryData(factoryRunsQuery('p1').queryKey, [
    buildFactoryRun({ reviews: review ? [review] : [] }),
  ]);
  renderWithProviders(
    <ThreadProvider threadId="t1">
      <MessageContent content={`\`\`\`json\n${JSON.stringify(answer, null, 2)}\n\`\`\``} />
    </ThreadProvider>,
  );
}

describe('ReviewAnswerCard', () => {
  beforeEach(() => {
    installTestDataLayer();
  });
  afterEach(() => {
    cleanup();
    resetTestDataLayer();
  });

  test('shows the verdict, the findings by severity and the criteria, not their json', async () => {
    show(ANSWER);
    const card = await screen.findByTestId('review-answer-card');
    expect(card.textContent).not.toContain('"verdict"');
    expect(screen.getByTestId('review-answer-verdict')).toHaveTextContent('Review passed');
    expect(card).toHaveTextContent('c61709e');
    expect(screen.getByTestId('review-answer-finding-0')).toHaveTextContent('Swallowed error');

    fireEvent.click(screen.getByTestId('review-answer-finding-1'));
    await waitFor(() => expect(card.querySelector('strong')?.textContent).toBe('detail'));
    expect(card).toHaveTextContent('src/a.ts:4');

    // Open by itself: one criterion is not met.
    expect(screen.getByTestId('review-answer-criteria')).toHaveTextContent('1 of 2 criteria met');
    expect(screen.getByLabelText('Unverified')).toBeInTheDocument();
    expect(card).toHaveTextContent('Needs a deployment.');
    expect(card).toHaveTextContent('C1');
  });

  test('takes the texts of the criteria and the verdict from the stored review', async () => {
    show(ANSWER, {
      ...ANSWER,
      verdict: 'fail',
      criteria: [ANSWER.criteria[0], { ...ANSWER.criteria[1], text: 'The badge shows' }],
      threadId: 't1',
      reviewedAt: '2026-12-26T00:00:00Z',
    });
    expect(await screen.findByText('The badge shows')).toBeInTheDocument();
    expect(screen.getByTestId('review-answer-verdict')).toHaveTextContent('Review failed');
  });
});
