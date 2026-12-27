/**
 * Component tests for a run's finding on the board (openspec
 * project-orchestrator-tools, task 4.6): what it shows, and a dismissal that
 * needs a reason.
 */
import { describe, expect, test, vi } from 'bun:test';

import type { FactoryRunFinding } from '@funny/shared/contracts/factory-findings';
import { fireEvent, render, screen } from '@testing-library/react';

import { FindingCard } from '@/components/factory-board/run-detail/RunFindings';
import { buildFactoryRun } from '@/data/factory/testing';

const RUN = {
  ...buildFactoryRun({ prUrl: 'https://github.com/o/r/pull/9' }),
  projectId: 'p1',
};

const OPEN: FactoryRunFinding = {
  id: 'f1',
  runId: 'r1',
  kind: 'flaky-test',
  title: 'Flaky login e2e',
  detail: 'Fails 1 in 5 on CI.',
  paths: ['e2e/login.spec.ts'],
  state: 'open',
  issueNumber: null,
  dismissReason: null,
  createdAt: '2026-12-18T10:00:00.000Z',
};

describe('FindingCard', () => {
  test('shows the kind, title, detail and paths, and dismisses with a reason', () => {
    const onDismiss = vi.fn();
    render(<FindingCard run={RUN} finding={OPEN} onDismiss={onDismiss} />);
    const card = screen.getByTestId('factory-finding-f1');
    expect(card).toHaveTextContent('flaky-test');
    expect(card).toHaveTextContent('Flaky login e2e');
    expect(card).toHaveTextContent('e2e/login.spec.ts');

    fireEvent.click(screen.getByTestId('factory-finding-dismiss'));
    const confirm = screen.getByTestId('factory-finding-dismiss-confirm');
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByTestId('factory-finding-dismiss-reason'), {
      target: { value: 'Tracked in #40' },
    });
    fireEvent.click(confirm);
    expect(onDismiss).toHaveBeenCalledWith('Tracked in #40');
  });

  test('a finding that became an issue names it and offers no dismissal', () => {
    render(
      <FindingCard
        run={RUN}
        finding={{ ...OPEN, state: 'issue_opened', issueNumber: 91 }}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByTestId('factory-finding-issue')).toHaveTextContent('#91');
    expect(screen.getByTestId('factory-finding-issue-f1-external')).toHaveAttribute(
      'href',
      'https://github.com/o/r/issues/91',
    );
    expect(screen.queryByTestId('factory-finding-dismiss')).toBeNull();
  });

  test('a dismissed finding shows its reason', () => {
    render(
      <FindingCard
        run={RUN}
        finding={{ ...OPEN, state: 'dismissed', dismissReason: 'duplicate' }}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByTestId('factory-finding-dismissed')).toHaveTextContent('duplicate');
  });
});
