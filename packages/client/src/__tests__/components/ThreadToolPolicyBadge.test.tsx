import { describe, expect, mock, test } from 'bun:test';

import { screen } from '@testing-library/react';

import { ThreadToolPolicyBadge } from '@/components/thread/header/ThreadToolPolicyBadge';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

// openspec agent-tool-policy: a thread whose policy is not Default shows it.
describe('ThreadToolPolicyBadge', () => {
  test('an orchestrator thread shows the policy name', () => {
    renderWithProviders(<ThreadToolPolicyBadge policy="orchestrator" />);
    expect(screen.getByTestId('thread-tool-policy')).toHaveTextContent('toolPolicy.orchestrator');
  });

  test.each([['default' as const], [undefined]])('shows nothing for %s', (policy) => {
    renderWithProviders(<ThreadToolPolicyBadge policy={policy} />);
    expect(screen.queryByTestId('thread-tool-policy')).toBeNull();
  });
});
