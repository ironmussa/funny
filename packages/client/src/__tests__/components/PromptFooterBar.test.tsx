import { describe, expect, mock, spyOn, test } from 'bun:test';

import { cleanup, fireEvent, screen } from '@testing-library/react';

import { PromptFooterBar } from '@/components/prompt-input/PromptFooterBar';
import { seedGitStatus } from '@/data/git/testing';
import { buildGithubConnection, seedGithubConnection } from '@/data/github-connection/testing';
import { seedProjects } from '@/data/projects/testing';
import { projectRunnerQuery } from '@/data/runner/queries';
import { getDataLayer } from '@/data/runtime';
import { buildThread, seedThreadIndex } from '@/data/threads/testing';
import { MOBILE_QUERY } from '@/hooks/use-mobile';
import { useUIStore } from '@/stores/ui-store';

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

  describe('the machine of the project', () => {
    const runner = (runnerId: string, status: 'online' | 'offline' = 'online') => ({
      runnerId,
      name: `${runnerId}-funny`,
      hostname: runnerId,
      os: 'linux',
      status,
      activeThreadCount: 0,
      assignedProjectIds: [],
      registeredAt: '',
      lastHeartbeatAt: new Date().toISOString(),
    });
    const renderPinnedTo = (dedicatedRunnerId: string | null) => {
      // SAFETY: the footer reads only the project's id, name, color and path.
      seedProjects([{ id: 'p1', name: 'Alpha', path: '/data/alpha', color: '#ff0000' } as never]);
      getDataLayer().queryClient.setQueryData(projectRunnerQuery('p1').queryKey, {
        projectId: 'p1',
        dedicatedRunnerId,
        grantedRunnerIds: [],
        hasGithubToken: false,
        generalRunnerId: 'laptop',
        runners: [runner('laptop'), runner('cloud', 'offline')],
      });
      renderWithProviders(
        <PromptFooterBar
          isNewThread={false}
          runtimeModes={[]}
          runtime="local"
          onRuntimeChange={() => {}}
          activeThread={buildThread({ id: 't9', projectId: 'p1', mode: 'local', branch: 'master' })}
        />,
      );
      return screen.getByTestId('powerline-segment-project');
    };

    test('is a server, with its runner on hover, when the project is pinned to another one', async () => {
      const segment = renderPinnedTo('cloud');
      expect(segment.querySelector('.lucide-server')).not.toBeNull();
      expect(segment.querySelector('.lucide-folder')).toBeNull();
      fireEvent.pointerEnter(segment, { pointerType: 'mouse' });
      fireEvent.mouseEnter(segment);
      fireEvent.mouseMove(segment);
      const details = await screen.findByTestId('powerline-project-runner');
      expect(details).toHaveTextContent('cloud-funny');
      expect(details).toHaveTextContent('Linux');
      expect(details).toHaveTextContent('/data/alpha');
    });

    test('is the folder on the general runner, pinned to it or not', () => {
      expect(renderPinnedTo(null).querySelector('.lucide-folder')).not.toBeNull();
      cleanup();
      expect(renderPinnedTo('laptop').querySelector('.lucide-folder')).not.toBeNull();
    });
  });

  // The desktop's dialog does not fit a phone: its diff was 65px wide.
  test('on a phone the changes chip opens the full-screen review, not the dialog', () => {
    const real = window.matchMedia.bind(window);
    const matchMedia = spyOn(window, 'matchMedia').mockImplementation((query) => ({
      ...real(query),
      matches: query === MOBILE_QUERY,
    }));
    try {
      useUIStore.setState({ openPanels: {}, reviewSubTab: 'graph' });
      // SAFETY: the footer reads only the project's id, name, color and path.
      seedProjects([{ id: 'p1', name: 'Alpha', path: '/tmp/alpha', color: '#ff0000' } as never]);
      const thread = buildThread({ id: 't3', projectId: 'p1', mode: 'local', branch: 'master' });
      seedThreadIndex({ threadsById: { t3: thread } });
      seedGitStatus([
        [
          thread,
          {
            state: 'dirty',
            dirtyFileCount: 3,
            unpushedCommitCount: 0,
            unpulledCommitCount: 0,
            hasRemoteBranch: false,
            isMergedIntoBase: false,
            linesAdded: 5,
            linesDeleted: 24,
          },
        ],
      ]);
      renderWithProviders(
        <PromptFooterBar
          isNewThread={false}
          runtimeModes={[]}
          runtime="local"
          onRuntimeChange={() => {}}
          activeThread={thread}
        />,
      );
      fireEvent.click(screen.getByTestId('prompt-powerline-diff'));
      expect(useUIStore.getState().openPanels.right).toBe('review');
      expect(useUIStore.getState().reviewSubTab).toBe('changes');
      expect(screen.queryByTestId('branch-uncommitted-dialog')).toBeNull();
    } finally {
      matchMedia.mockRestore();
      useUIStore.setState({ openPanels: {} });
    }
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
        runtimeModes={[{ value: 'local', label: 'Local' }]}
        runtime="local"
        onRuntimeChange={() => {}}
        sandboxToggle={{ projectId: 'p1', label: 'InstaBox', enabled, setEnabled: () => {} }}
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
