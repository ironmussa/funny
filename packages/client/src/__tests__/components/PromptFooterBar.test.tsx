import { describe, expect, mock, test } from 'bun:test';

import { screen } from '@testing-library/react';

import { PromptFooterBar } from '@/components/prompt-input/PromptFooterBar';
import { seedProjects } from '@/data/projects/testing';
import { buildThread } from '@/data/threads/testing';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

describe('PromptFooterBar', () => {
  // The context ring is in the toolbar; the footer shows the thread's powerline,
  // with the THREAD's project (in the grid each column's prompt belongs to a
  // different thread than the global selection).
  test("a follow-up shows the powerline with the thread's own project and branch", () => {
    // SAFETY: the footer reads only the project's id, name, color and path.
    seedProjects([
      { id: 'p1', name: 'Alpha', path: '/tmp/alpha', color: '#ff0000' } as never,
      { id: 'p2', name: 'Beta', path: '/tmp/beta', color: '#00ff00' } as never,
    ]);
    const thread = buildThread({
      id: 't1',
      projectId: 'p1',
      title: 'T',
      status: 'idle',
      mode: 'local',
      branch: 'master',
    });
    renderWithProviders(
      <PromptFooterBar
        isNewThread={false}
        runtimeModes={[]}
        runtime="local"
        onRuntimeChange={() => {}}
        activeThread={thread}
      />,
    );
    const powerline = screen.getByTestId('prompt-powerline');
    expect(powerline).toHaveTextContent('Alpha');
    expect(powerline).toHaveTextContent('master');
    expect(screen.queryByText('Beta')).toBeNull();
  });

  test('a scratch thread shows no footer', () => {
    const thread = buildThread({ id: 't2', projectId: '', title: 'T', isScratch: true });
    const { container } = renderWithProviders(
      <PromptFooterBar
        isNewThread={false}
        runtimeModes={[]}
        runtime="local"
        onRuntimeChange={() => {}}
        activeThread={thread}
      />,
    );
    expect(container.innerHTML).toBe('');
  });
});
