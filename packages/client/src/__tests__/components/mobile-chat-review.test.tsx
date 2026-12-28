import { afterAll, afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

import { openTool } from '@/components/workbench/workbench-controller';
import { buildThread, seedThreadIndex } from '@/data/threads/testing';
import { useBackClosesLayer } from '@/hooks/use-back-closes-layer';
import { gitApi } from '@/lib/api/git';
import { ThreadProvider } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { flushAsyncUpdates } from '../helpers/render';

// The review on a phone: reached from the thread, and closed by the phone's Back button.

mock.module('@/components/thread/MessageStream', () => ({ MessageStream: () => null }));
mock.module('@/components/PromptInput', () => ({ PromptInput: () => null }));

/** The review's file list, with a diff that opens over it as `MobileDiffView` does. */
function FakeReviewPane() {
  const [file, setFile] = useState<string | null>(null);
  useBackClosesLayer('diff', !!file, () => setFile(null));
  return (
    <>
      <button data-testid="open-file" onClick={() => setFile('a.ts')} />
      {file && <button data-testid="diff" onClick={() => setFile(null)} />}
    </>
  );
}
mock.module('@/components/ReviewPane', () => ({ ReviewPane: FakeReviewPane }));

const { ChatView } = await import('@/components/mobile/ChatView');

const realSelectThread = useThreadStore.getState().selectThread;
const getGitStatus = vi.spyOn(gitApi, 'getGitStatus');

function Probe() {
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="path">{useLocation().pathname}</output>
      <button data-testid="history-back" onClick={() => navigate(-1)} />
      <button data-testid="history-forward" onClick={() => navigate(1)} />
    </>
  );
}

const back = () => act(async () => screen.getByTestId('history-back').click());
const forward = () => act(async () => screen.getByTestId('history-forward').click());
const path = () => screen.getByTestId('path').textContent;

async function renderChat() {
  const thread = {
    ...buildThread({ id: 't1', projectId: 'p1', status: 'completed' }),
    messages: [],
  };
  seedThreadIndex({ threadsById: { t1: thread } });
  // SAFETY: the view reads only the thread's own fields and its messages.
  useThreadStore.setState({ activeThread: thread, threadDataById: { t1: thread } } as never);
  render(
    <StrictMode>
      <MemoryRouter initialEntries={['/projects/p1', '/chat']} initialIndex={1}>
        <Probe />
        <Routes>
          <Route
            path="/chat"
            element={
              <ThreadProvider threadId="t1">
                <ChatView projectId="p1" threadId="t1" onBack={() => {}} />
              </ThreadProvider>
            }
          />
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>
    </StrictMode>,
  );
  await flushAsyncUpdates();
}

async function openReview() {
  await act(async () => openTool('changes'));
  await screen.findByTestId('open-file');
}

beforeEach(() => {
  getGitStatus.mockReset();
  // SAFETY: a request that never answers: only the asking matters here.
  getGitStatus.mockReturnValue(new Promise(() => {}) as never);
  useThreadStore.setState({ selectThread: async () => {} });
  useUIStore.setState({ openPanels: {} });
});
afterEach(() => useUIStore.setState({ openPanels: {} }));
afterAll(() => {
  getGitStatus.mockRestore();
  useThreadStore.setState({
    selectThread: realSelectThread,
    activeThread: null,
    threadDataById: {},
  });
});

describe('the review of a thread on a phone', () => {
  test('opening the thread asks for its git status, which the changes chip needs', async () => {
    await renderChat();
    expect(getGitStatus.mock.calls.map(([id]) => id)).toContain('t1');
  });

  test('opening the Changes tool (the chip, /diff) shows the full-screen review', async () => {
    await renderChat();
    expect(screen.queryByTestId('mobile-review-overlay')).toBeNull();
    await openReview();
    expect(screen.getByTestId('mobile-review-overlay')).toBeInTheDocument();
  });

  test('Back closes the diff, then the review, then leaves the thread', async () => {
    await renderChat();
    await openReview();
    fireEvent.click(screen.getByTestId('open-file'));
    await flushAsyncUpdates();

    await back();
    expect(screen.queryByTestId('diff')).toBeNull();
    expect(screen.getByTestId('mobile-review-overlay')).toBeInTheDocument();

    await back();
    expect(screen.queryByTestId('mobile-review-overlay')).toBeNull();
    expect(path()).toBe('/chat');

    await back();
    expect(path()).toBe('/projects/p1');
  });

  test('closing with the buttons leaves no history entry behind', async () => {
    await renderChat();
    await openReview();
    fireEvent.click(screen.getByTestId('open-file'));
    await flushAsyncUpdates();
    fireEvent.click(screen.getByTestId('diff'));
    await flushAsyncUpdates();
    expect(screen.getByTestId('mobile-review-overlay')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mobile-review-back'));
    await flushAsyncUpdates();
    expect(screen.queryByTestId('mobile-review-overlay')).toBeNull();

    await back();
    expect(path()).toBe('/projects/p1');
  });

  test('closing the review under an open diff steps back over both entries', async () => {
    await renderChat();
    await openReview();
    fireEvent.click(screen.getByTestId('open-file'));
    await flushAsyncUpdates();
    act(() => useUIStore.getState().closeRightPanel());
    await flushAsyncUpdates();

    await back();
    await waitFor(() => expect(path()).toBe('/projects/p1'));
  });

  test('the review opens again after Back, and Forward does not trap the user', async () => {
    await renderChat();
    await openReview();
    await back();
    await forward();
    await flushAsyncUpdates();
    expect(screen.queryByTestId('mobile-review-overlay')).toBeNull();

    await openReview();
    await back();
    expect(screen.queryByTestId('mobile-review-overlay')).toBeNull();
    await back();
    expect(path()).toBe('/projects/p1');
  });
});
