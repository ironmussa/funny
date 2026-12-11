import { afterAll, beforeAll, describe, test, expect, mock } from 'bun:test';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { unmockedExport } from '../helpers/unmocked-export';

// Regression: on mobile, opening a thread from the search results and then
// pressing Back must return to the search screen (with the query intact), not
// jump all the way back to the project's thread list. Previously ChatView's
// onBack always went to the `threads` screen, dropping the user out of search.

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
  ProjectListView: ({ onSelect }: { onSelect: (id: string) => void }) => (
    <button data-testid="select-project" onClick={() => onSelect('p1')} />
  ),
}));

mock.module('@/components/mobile/ThreadListView', () => ({
  ThreadListView: ({ onSearch }: { onSearch: () => void }) => (
    <div data-testid="screen-threads">
      <button data-testid="open-search" onClick={onSearch} />
    </div>
  ),
}));

mock.module('@/components/mobile/NewThreadView', () => ({
  NewThreadView: () => <div data-testid="screen-new-thread" />,
}));

mock.module('@/components/mobile/SearchView', () => ({
  SearchView: ({
    query,
    onSelectThread,
  }: {
    query: string;
    onSelectThread: (id: string) => void;
  }) => (
    <div data-testid="screen-search" data-query={query}>
      <button data-testid="select-result" onClick={() => onSelectThread('t1')} />
    </div>
  ),
}));

mock.module('@/components/mobile/ChatView', () => ({
  ChatView: ({ onBack }: { onBack: () => void }) => (
    <button data-testid="chat-back" onClick={onBack} />
  ),
}));

// Imported after the mocks, which bun does not hoist.
const { MobilePage } = await import('@/components/MobilePage');
const { useProjectStore } = await import('@/stores/project-store');

// MobilePage loads the project list on mount; keep that off the network.
const realLoadProjects = useProjectStore.getState().loadProjects;
beforeAll(() => useProjectStore.setState({ loadProjects: () => Promise.resolve() }));
afterAll(() => useProjectStore.setState({ loadProjects: realLoadProjects }));

describe('MobilePage search → result → back', () => {
  test('Back from a chat opened via search returns to the search screen', async () => {
    render(
      <MemoryRouter>
        <MobilePage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByTestId('select-project'));
    fireEvent.click(screen.getByTestId('open-search'));
    await waitFor(() => expect(screen.getByTestId('screen-search')).toBeTruthy());

    fireEvent.click(screen.getByTestId('select-result'));
    fireEvent.click(await screen.findByTestId('chat-back'));

    // Returns to search, not the thread list.
    expect(screen.getByTestId('screen-search')).toBeTruthy();
    expect(screen.queryByTestId('screen-threads')).toBeNull();
  });

  test('Back from a chat opened via the thread list returns to the thread list', async () => {
    const { unmount } = render(
      <MemoryRouter>
        <MobilePage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByTestId('select-project'));
    await waitFor(() => expect(screen.getByTestId('screen-threads')).toBeTruthy());

    // Navigate seam (e.g. result toast) opens chat with from: 'threads'.
    const { getNavigate } = await import('@/stores/thread-store-internals');
    act(() => {
      getNavigate()?.('/projects/p1/threads/t1');
    });
    fireEvent.click(await screen.findByTestId('chat-back'));

    expect(screen.getByTestId('screen-threads')).toBeTruthy();
    expect(screen.queryByTestId('screen-search')).toBeNull();
    unmount();
  });
});
