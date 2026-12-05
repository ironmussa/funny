import { beforeEach, describe, expect, test } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';

import { useTodoSnapshotIndex } from '@/hooks/use-todo-panel';
import { ThreadProvider } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';

const THREAD_ID = 'thread-1';

function todoWrite(id: string) {
  return {
    id,
    name: 'TodoWrite',
    input: JSON.stringify({ todos: [{ content: 'step', status: 'pending', activeForm: 'step' }] }),
  };
}

function message(id: string, toolCalls: unknown[] = []) {
  return { id, threadId: THREAD_ID, role: 'assistant', content: id, toolCalls };
}

function setMessages(messages: unknown[]) {
  act(() => {
    useThreadStore.setState({
      // SAFETY: the hook reads only the thread's messages.
      threadDataById: { [THREAD_ID]: { id: THREAD_ID, messages } } as never,
    });
  });
}

function wrapper({ children }: { children: ReactNode }) {
  return <ThreadProvider threadId={THREAD_ID}>{children}</ThreadProvider>;
}

describe('useTodoSnapshotIndex', () => {
  beforeEach(() => {
    setMessages([]);
  });

  test('keeps the same map while a streamed event adds no task list', () => {
    const first = message('m1', [todoWrite('tc-1')]);
    setMessages([first]);
    const { result } = renderHook(() => useTodoSnapshotIndex(), { wrapper });
    const index = result.current;
    expect([...index]).toEqual([['tc-1', 0]]);

    // Every message row takes the map as a prop: a new one re-renders them all.
    setMessages([first, message('m2')]);
    expect(result.current).toBe(index);
  });

  test('indexes a task list written later', () => {
    const first = message('m1', [todoWrite('tc-1')]);
    setMessages([first]);
    const { result } = renderHook(() => useTodoSnapshotIndex(), { wrapper });

    setMessages([first, message('m2', [todoWrite('tc-2')])]);
    expect([...result.current]).toEqual([
      ['tc-1', 0],
      ['tc-2', 1],
    ]);
  });
});
