import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import type { ReactNode } from 'react';

import {
  graphRepositoryKey,
  useGraphGitContext,
} from '@/components/commit-graph/use-graph-git-context';
import { buildThread } from '@/data/threads/testing';
import { ThreadProvider } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';

import { installTestDataLayer, resetTestDataLayer } from '../../helpers/data-layer-harness';

const mockApi = (() => ({ getThread: vi.fn(), getThreadEvents: vi.fn() }))();
mock.module('@/lib/api', () => ({ api: mockApi }));

const ID = 'V1StGXR8_Z5jdHi6B-myT';
mock.module('@/hooks/use-right-pane-target', () => ({
  useRightPaneProjectId: () => 'p1',
}));
mock.module('@/hooks/use-focused-thread-id', () => ({ useFocusedThreadId: () => ID }));

const wrapper = ({ children }: { children: ReactNode }) => (
  <ThreadProvider threadId={ID}>{children}</ThreadProvider>
);

beforeEach(() => {
  installTestDataLayer();
  useThreadStore.setState({ selectedThreadId: null, activeThread: null, threadDataById: {} });
});
afterEach(() => {
  useThreadStore.getState().discardCreatedThread(ID);
  resetTestDataLayer();
});

describe('useGraphGitContext', () => {
  // Regression: the graph asked for the history of a thread the server did not
  // have yet, and showed a "Failed to load log: Thread not found" toast.
  test('a thread being created has no history to read until the server confirms it', async () => {
    useThreadStore.getState().seedCreatedThread({
      id: ID,
      projectId: 'p1',
      userId: 'user-1',
      title: 'Go',
      prompt: 'Go',
      mode: 'local',
      provider: 'claude',
      model: 'opus',
      permissionMode: 'autoEdit',
    });
    const { result } = renderHook(() => useGraphGitContext(), { wrapper });
    expect(result.current).toMatchObject({ hasGitContext: false, awaitingThread: true });

    const server = buildThread({ id: ID, projectId: 'p1', title: 'Go', mode: 'local' });
    mockApi.getThread.mockReturnValue(okAsync({ ...server, messages: [] }));
    mockApi.getThreadEvents.mockReturnValue(okAsync({ events: [] }));
    await act(() => useThreadStore.getState().confirmCreatedThread(server));

    expect(result.current).toMatchObject({ hasGitContext: true, awaitingThread: false });
  });
});

describe('graphRepositoryKey', () => {
  test('is the project for its own view and its threads, and a sandbox thread is alone', () => {
    const project = graphRepositoryKey(undefined, null, 'p1');
    expect(graphRepositoryKey('t1', { projectId: 'p1', runtime: 'local' }, null)).toBe(project);
    expect(graphRepositoryKey('t2', { projectId: 'p1' }, null)).toBe(project);
    expect(graphRepositoryKey('t3', { projectId: 'p2' }, null)).not.toBe(project);
    expect(graphRepositoryKey('t4', { projectId: 'p1', runtime: 'sandbox' }, null)).not.toBe(
      project,
    );
  });
});
