import { afterAll, beforeAll, describe, test, expect, mock } from 'bun:test';

import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { getNavigate } from '@/stores/thread-store-internals';

import { unmockedExport } from '../helpers/unmocked-export';

// Store-driven actions must update the mobile route and open the target thread.

mock.module('@/hooks/use-org-auto-switch', () => ({ useOrgAutoSwitch: () => {} }));

mock.module('@/hooks/use-ws', () => ({
  useWS: () => {},
  getActiveWS: () => null,
  subscribeActiveWS: () => () => {},
  sendTerminalRealtime: () => {},
}));

mock.module('@/stores/thread-context', () => ({
  ThreadProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useThreadId: unmockedExport,
  useOptionalThreadId: unmockedExport,
  useThreadSelector: unmockedExport,
  useThreadStatus: unmockedExport,
  useThreadProjectId: unmockedExport,
  useOptionalThreadProjectId: unmockedExport,
  useThreadWorktreePath: unmockedExport,
  useThreadWorkspacePath: unmockedExport,
  useThreadBranch: unmockedExport,
  useThreadMessages: unmockedExport,
  useThreadEvents: unmockedExport,
  useCompactionEvents: unmockedExport,
  useThreadCore: unmockedExport,
  useActiveThreadView: unmockedExport,
  useThreadViewById: unmockedExport,
  useActiveThreadSelect: unmockedExport,
  useThreadViewSelect: unmockedExport,
  getThreadById: unmockedExport,
}));

mock.module('@/components/ui/toast', () => ({ Toaster: () => null, toast: {} }));

mock.module('@/components/mobile/ProjectListView', () => ({
  ProjectListView: () => <div data-testid="screen-projects" />,
}));
mock.module('@/components/mobile/ThreadListView', () => ({
  ThreadListView: ({ projectId }: { projectId: string }) => (
    <div data-testid={`screen-threads-${projectId}`} />
  ),
}));
mock.module('@/components/mobile/NewThreadView', () => ({
  NewThreadView: () => <div data-testid="screen-new-thread" />,
}));
mock.module('@/components/mobile/ChatView', () => ({
  ChatView: ({ projectId, threadId }: { projectId: string; threadId: string }) => (
    <div data-testid={`screen-chat-${projectId}-${threadId}`} />
  ),
}));

// Imported after the mocks, which bun does not hoist.
const { MobilePage } = await import('@/components/MobilePage');
const { useProjectStore } = await import('@/stores/project-store');

// MobilePage loads the project list on mount; keep that off the network.
const realLoadProjects = useProjectStore.getState().loadProjects;
beforeAll(() => useProjectStore.setState({ loadProjects: () => Promise.resolve() }));
afterAll(() => useProjectStore.setState({ loadProjects: realLoadProjects }));

describe('MobilePage navigate seam', () => {
  test('store navigate to a thread route opens the chat view', async () => {
    render(
      <MemoryRouter>
        <MobilePage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId('screen-projects')).toBeTruthy());

    act(() => {
      getNavigate()?.('/projects/p1/threads/t1');
    });

    expect(screen.getByTestId('screen-chat-p1-t1')).toBeTruthy();
  });

  test('org-prefixed thread route is parsed and opens the chat view', async () => {
    render(
      <MemoryRouter>
        <MobilePage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getAllByTestId('screen-projects').length).toBeGreaterThan(0));

    act(() => {
      getNavigate()?.('/acme/projects/p2/threads/t2');
    });

    expect(screen.getByTestId('screen-chat-p2-t2')).toBeTruthy();
  });
});
