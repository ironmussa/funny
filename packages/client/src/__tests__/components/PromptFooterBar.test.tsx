import { describe, expect, mock, test } from 'bun:test';

import { screen } from '@testing-library/react';

import { PromptFooterBar } from '@/components/prompt-input/PromptFooterBar';
import { buildThread } from '@/data/threads/testing';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

describe('PromptFooterBar', () => {
  // The thread's project and branch are in its header, and the context ring is
  // in the toolbar beside the attach button: an ordinary thread has no footer.
  test('a follow-up on an ordinary thread shows no footer and no powerline', () => {
    const thread = buildThread({ id: 't1', projectId: 'p1', title: 'T', status: 'idle' });
    const { container } = renderWithProviders(
      <PromptFooterBar
        isNewThread={false}
        runtimeModes={[]}
        runtime="local"
        onRuntimeChange={() => {}}
        activeThread={thread}
      />,
    );
    expect(screen.queryByTestId('prompt-powerline')).toBeNull();
    expect(container.innerHTML).toBe('');
  });
});
