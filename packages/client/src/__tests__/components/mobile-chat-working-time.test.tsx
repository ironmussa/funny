import { afterAll, afterEach, beforeEach, expect, mock, setSystemTime, test, vi } from 'bun:test';

import { stubGlobal, unstubAllGlobals } from '@funny/test-kit';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { buildThread, seedThreadIndex } from '@/data/threads/testing';
import { gitApi } from '@/lib/api/git';
import { ThreadProvider } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';

import { flushAsyncUpdates } from '../helpers/render';

mock.module('@/components/PromptInput', () => ({ PromptInput: () => null }));
mock.module('@/components/thread/FrozenMessageList', () => ({ FrozenMessageList: () => null }));

class IdleObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const { ChatView } = await import('@/components/mobile/ChatView');

const realSelectThread = useThreadStore.getState().selectThread;
const getGitStatus = vi.spyOn(gitApi, 'getGitStatus');

beforeEach(() => {
  stubGlobal('IntersectionObserver', IdleObserver);
  // SAFETY: a request that never answers: the git status does not matter here.
  getGitStatus.mockReturnValue(new Promise(() => {}) as never);
  useThreadStore.setState({ selectThread: async () => {} });
});
afterEach(() => {
  setSystemTime();
  unstubAllGlobals();
});
afterAll(() => {
  getGitStatus.mockRestore();
  useThreadStore.setState({
    selectThread: realSelectThread,
    activeThread: null,
    threadDataById: {},
  });
});

test('after a reload, the working time counts from the prompt, not from the page load', async () => {
  setSystemTime(new Date('2026-11-17T10:05:00.000Z'));
  const prompt = {
    id: 'u1',
    threadId: 't1',
    role: 'user',
    content: 'Fix the total',
    timestamp: '2026-11-17T10:00:00.000Z',
  };
  const thread = {
    ...buildThread({ id: 't1', projectId: 'p1', status: 'running' }),
    messages: [prompt],
    lastUserMessage: prompt,
  };
  seedThreadIndex({ threadsById: { t1: thread } });
  // SAFETY: the view reads only the thread's own fields and its messages.
  useThreadStore.setState({ activeThread: thread, threadDataById: { t1: thread } } as never);

  render(
    <MemoryRouter>
      <ThreadProvider threadId="t1">
        <ChatView projectId="p1" threadId="t1" onBack={() => {}} />
      </ThreadProvider>
    </MemoryRouter>,
  );
  await flushAsyncUpdates();

  expect(screen.getByTestId('agent-working-elapsed')).toHaveTextContent(/\b5m/);
});
