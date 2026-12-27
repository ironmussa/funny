/**
 * Component tests for `FactoryGateCard` (openspec
 * factory-definition-and-measurement, task 4.9).
 */
import { describe, expect, test, vi } from 'bun:test';

import type { FactoryGateAnswer } from '@funny/shared/contracts/factory-gates';
import { fireEvent, render, screen } from '@testing-library/react';

import { FactoryGateCard } from '@/components/factory-board/FactoryGateCard';

const OPEN_GATE: FactoryGateAnswer = {
  id: 'g1',
  runId: 'r1',
  stepId: 'confirm_migrations',
  visit: '1',
  message: 'This PR adds a database migration. Confirm before merging.',
  state: 'open',
  headSha: 'abcdef1234567890',
  answeredBy: null,
  comment: null,
  openedAt: '2026-12-10T10:00:00.000Z',
  expiresAt: null,
  answeredAt: null,
};

describe('FactoryGateCard', () => {
  test('renders message, commit SHA, and sends approve or reject with comment', () => {
    const onAnswer = vi.fn();
    render(<FactoryGateCard prUrl={null} gate={OPEN_GATE} onAnswer={onAnswer} />);

    expect(screen.getByTestId('factory-gate-sha')).toHaveTextContent('abcdef1');
    expect(screen.getByTestId('factory-gate-message')).toHaveTextContent('database migration');

    fireEvent.change(screen.getByTestId('factory-gate-comment'), {
      target: { value: 'needs rollback script' },
    });
    fireEvent.click(screen.getByTestId('factory-gate-reject'));
    expect(onAnswer).toHaveBeenCalledWith('rejected', 'needs rollback script');

    fireEvent.click(screen.getByTestId('factory-gate-approve'));
    expect(onAnswer).toHaveBeenCalledWith('approved', 'needs rollback script');
  });
});
