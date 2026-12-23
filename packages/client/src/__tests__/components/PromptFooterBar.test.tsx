import { describe, expect, mock, test } from 'bun:test';

import { screen } from '@testing-library/react';

import { PromptFooterBar } from '@/components/prompt-input/PromptFooterBar';
import { buildGithubConnection, seedGithubConnection } from '@/data/github-connection/testing';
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

  test('a new sandbox thread offers to connect GitHub; a local one does not', () => {
    seedGithubConnection('p1', buildGithubConnection({ step: 'authorize', connection: null }));
    const footer = (enabled: boolean) => (
      <PromptFooterBar
        isNewThread
        projectId="p1"
        runtimeModes={[{ value: 'local', label: 'Local' }]}
        runtime="local"
        onRuntimeChange={() => {}}
        sandboxToggle={{ label: 'InstaBox', enabled, setEnabled: () => {} }}
      />
    );
    const { rerender } = renderWithProviders(footer(false));
    expect(screen.queryByTestId('github-connect-notice')).toBeNull();
    rerender(footer(true));
    expect(screen.getByTestId('github-connect-start')).toBeInTheDocument();
  });

  // openspec agent-tool-policy: the policy of a new thread.
  describe('the tool policy of a new thread', () => {
    const renderFooter = (extra: {
      provider?: string;
      runtime?: string;
      toolPolicy?: 'default' | 'orchestrator';
      onToolPolicyChange?: (policy: 'default' | 'orchestrator') => void;
    }) =>
      renderWithProviders(
        <PromptFooterBar
          isNewThread
          runtimeModes={[]}
          runtime={extra.runtime ?? 'local'}
          onRuntimeChange={() => {}}
          provider={extra.provider ?? 'claude'}
          toolPolicy={extra.toolPolicy}
          onToolPolicyChange={'onToolPolicyChange' in extra ? extra.onToolPolicyChange : () => {}}
        />,
      );

    test('Default is preselected', () => {
      renderFooter({});
      expect(screen.getByTestId('new-thread-tool-policy')).toHaveTextContent('toolPolicy.default');
    });

    test('shows the Orchestrator once chosen on Claude', () => {
      renderFooter({ toolPolicy: 'orchestrator' });
      expect(screen.getByTestId('new-thread-tool-policy')).toHaveTextContent(
        'toolPolicy.orchestrator',
      );
    });

    test.each([
      ['another provider', { provider: 'codex' }],
      ['a sandbox', { runtime: 'sandbox' }],
    ])('reads as Default where the Orchestrator cannot run: %s', (_name, extra) => {
      renderFooter({ toolPolicy: 'orchestrator', ...extra });
      const trigger = screen.getByTestId('new-thread-tool-policy');
      expect(trigger).toHaveTextContent('toolPolicy.default');
      expect(trigger).not.toHaveTextContent('toolPolicy.orchestrator');
    });

    test('is not shown without a setter (a form that cannot choose it)', () => {
      const { container } = renderFooter({ onToolPolicyChange: undefined });
      expect(container.innerHTML).toBe('');
    });
  });
});
