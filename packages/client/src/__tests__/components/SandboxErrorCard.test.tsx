import { describe, expect, test, mock } from 'bun:test';

import type { ThreadEvent } from '@funny/shared';
import { screen } from '@testing-library/react';

import { SandboxErrorCard } from '@/components/thread/SandboxErrorCard';
import { SandboxRecoveredCard } from '@/components/thread/SandboxRecoveredCard';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const event = (data: Record<string, unknown>): ThreadEvent => ({
  id: 'ev-1',
  threadId: 't-1',
  type: 'sandbox:error',
  data: JSON.stringify(data),
  createdAt: new Date().toISOString(),
});

describe('SandboxErrorCard', () => {
  test('explains why GitHub is not available and what to do', () => {
    renderWithProviders(
      <SandboxErrorCard
        event={event({
          phase: 'github',
          kind: 'not-installed',
          message: 'The GitHub App is not installed on acme/app',
          hint: 'Install the GitHub App on this repository',
        })}
      />,
    );
    const card = screen.getByTestId('sandbox-error-card-ev-1');
    expect(card).toHaveTextContent('GitHub is not available in this sandbox');
    expect(card).toHaveTextContent('Install the GitHub App on this repository');
  });

  test("shows what failed, the provider's message and what to do", () => {
    renderWithProviders(
      <SandboxErrorCard
        event={event({
          phase: 'setup',
          kind: 'quota',
          message: 'Trial accounts can run 2 concurrent sandboxes.',
          hint: "The sandbox provider's plan limit was reached.",
        })}
      />,
    );
    const card = screen.getByTestId('sandbox-error-card-ev-1');
    expect(card).toHaveTextContent('The sandbox could not be prepared');
    expect(card).toHaveTextContent('Trial accounts can run 2 concurrent sandboxes.');
    expect(card).toHaveTextContent("The sandbox provider's plan limit was reached.");
  });

  test('a failed wake says the sandbox could not be resumed', () => {
    renderWithProviders(<SandboxErrorCard event={event({ phase: 'wake', message: 'expired' })} />);
    expect(screen.getByTestId('sandbox-error-card-ev-1')).toHaveTextContent(
      'The sandbox could not be resumed',
    );
  });
});

describe('SandboxRecoveredCard', () => {
  const recovered = (data: Record<string, unknown>): ThreadEvent => ({
    ...event(data),
    type: 'sandbox:recovered',
  });

  test('says from when the recovered files are', () => {
    renderWithProviders(
      <SandboxRecoveredCard
        event={recovered({ found: true, savedAt: '2026-12-22T10:00:00.000Z' })}
      />,
    );
    expect(screen.getByTestId('sandbox-recovered-card-ev-1')).toHaveTextContent(
      'Work recovered in a new sandbox',
    );
  });

  test('says when there was no copy of the earlier work', () => {
    renderWithProviders(<SandboxRecoveredCard event={recovered({ found: false })} />);
    expect(screen.getByTestId('sandbox-recovered-card-ev-1')).toHaveTextContent(
      'GitHub has no copy of its work',
    );
  });
});
