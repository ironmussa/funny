import { describe, expect, test } from 'bun:test';

import { buildThreadWithMessages } from '@/data/threads/testing';
import { resolveTerminalScope } from '@/hooks/use-terminal-scope';
import { SCRATCH_TERMINAL_SCOPE_ID } from '@/stores/terminal-store';

import { buildMessage } from '../helpers/builders-stores';

const regularThread = {
  id: 'grid-thread',
  projectId: 'grid-project',
  isScratch: false,
  worktreePath: '/worktrees/grid-thread',
};

describe('resolveTerminalScope', () => {
  test("uses the focused thread's project and worktree, not the selected project", () => {
    expect(resolveTerminalScope(regularThread, 'stale-project')).toEqual({
      scopeId: 'grid-project',
      scratchThreadId: null,
      worktreePath: '/worktrees/grid-thread',
    });
  });

  test('uses the selected project when no thread is focused', () => {
    expect(resolveTerminalScope(null, 'selected-project')).toEqual({
      scopeId: 'selected-project',
      scratchThreadId: null,
      worktreePath: null,
    });
  });

  test('a scratch thread has its own scope', () => {
    const scratch = { id: 's1', projectId: '', isScratch: true, worktreePath: undefined };
    expect(resolveTerminalScope(scratch, 'stale-project')).toEqual({
      scopeId: SCRATCH_TERMINAL_SCOPE_ID,
      scratchThreadId: 's1',
      worktreePath: null,
    });
  });

  test('routes a sandbox thread terminal to its sandbox', () => {
    const sandboxThread = { ...regularThread, id: 'sandbox-thread', runtime: 'sandbox' as const };
    expect(resolveTerminalScope(sandboxThread, null)).toEqual({
      scopeId: 'grid-project',
      scratchThreadId: null,
      sandboxThreadId: 'sandbox-thread',
      worktreePath: '/worktrees/grid-thread',
    });
  });
});

describe('useTerminalScope subscriptions', () => {
  test('does not re-render when only the focused thread messages change', async () => {
    const { act, renderHook } = await import('@testing-library/react');
    const { createElement } = await import('react');
    const { MemoryRouter } = await import('react-router-dom');
    const { useTerminalScope } = await import('@/hooks/use-terminal-scope');
    const { useThreadStore } = await import('@/stores/thread-store');
    const base = buildThreadWithMessages({
      id: 'active-thread',
      projectId: 'p1',
      isScratch: false,
      worktreePath: '/worktrees/active-thread',
    });
    act(() => useThreadStore.setState({ threadDataById: { [base.id]: base } }));

    let renders = 0;
    const { result } = renderHook(
      () => {
        renders += 1;
        return useTerminalScope();
      },
      {
        wrapper: ({ children }) =>
          createElement(
            MemoryRouter,
            { initialEntries: ['/projects/p1/threads/active-thread'] },
            children,
          ),
      },
    );
    expect(result.current.scopeId).toBe('p1');
    const before = renders;

    act(() =>
      useThreadStore.setState({
        threadDataById: {
          [base.id]: { ...base, messages: [buildMessage({ id: 'm1', content: 'streamed' })] },
        },
      }),
    );
    expect(renders).toBe(before);

    act(() =>
      useThreadStore.setState({
        threadDataById: { [base.id]: { ...base, worktreePath: '/worktrees/moved' } },
      }),
    );
    expect(renders).toBe(before + 1);
    expect(result.current.worktreePath).toBe('/worktrees/moved');
  });
});
