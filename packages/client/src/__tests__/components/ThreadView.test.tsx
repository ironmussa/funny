import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

import { act, screen, waitFor } from '@testing-library/react';

import { buildMessage } from '../helpers/builders-components';
import { renderWithProviders } from '../helpers/render';

// ── IntersectionObserver polyfill for jsdom ─────────────────────
class MockIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.defineProperty(globalThis, 'IntersectionObserver', {
  writable: true,
  configurable: true,
  value: MockIntersectionObserver,
});

// ── Mocks ───────────────────────────────────────────────────────

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallbackOrOpts?: string | Record<string, any>) =>
      typeof fallbackOrOpts === 'string' ? fallbackOrOpts : key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/lib/api', async () => {
  const { okAsync } = await import('neverthrow');
  return {
    api: {
      sendMessage: vi.fn().mockReturnValue(okAsync({})),
      stopThread: vi.fn().mockReturnValue(okAsync({})),
      approveTool: vi.fn().mockReturnValue(okAsync({})),
      listBranches: vi
        .fn()
        .mockReturnValue(okAsync({ branches: [], defaultBranch: 'main', currentBranch: 'main' })),
      listWorktrees: vi.fn().mockReturnValue(okAsync([])),
      listSkills: vi.fn().mockReturnValue(okAsync({ skills: [] })),
      remoteUrl: vi.fn().mockReturnValue(okAsync({ url: '' })),
      browseFiles: vi.fn().mockReturnValue(okAsync({ entries: [] })),
    },
  };
});

mock.module('@/components/ImageLightbox', () => ({
  ImageLightbox: () => null,
}));

mock.module('@/components/thread/ProjectHeader', () => ({
  ProjectHeader: () => <div data-testid="project-header" />,
}));

mock.module('@/components/thread/NewThreadInput', () => ({
  NewThreadInput: () => <div data-testid="new-thread-input" />,
}));

mock.module('@/components/thread/AgentStatusCards', () => ({
  AgentResultCard: ({ status, cost }: any) => (
    <div data-testid="agent-result-card">
      {status} - ${cost}
    </div>
  ),
  AgentInterruptedCard: () => <div data-testid="agent-interrupted-card" />,
  AgentStoppedCard: () => <div data-testid="agent-stopped-card" />,
}));

mock.module('@/hooks/use-minute-tick', () => ({
  useMinuteTick: () => {},
}));

mock.module('@/hooks/use-todo-panel', () => ({
  useTodoSnapshotIndex: () => new Map(),
}));

const actualStoresSettingsStore = { ...(await import('@/stores/settings-store')) };
mock.module('@/stores/settings-store', () => {
  const actual = actualStoresSettingsStore;
  return {
    ...actual,
    useSettingsStore: Object.assign(() => ({ fontSize: 'default' }), {
      getState: () => ({ toolPermissions: {}, fontSize: 'default' }),
    }),
    deriveToolLists: () => ({ allowedTools: [], disallowedTools: [] }),
  };
});

mock.module('@/components/ToolCallCard', () => ({
  ToolCallCard: ({ name }: any) => <div data-testid="tool-call-card">{name}</div>,
}));

mock.module('@/components/ToolCallGroup', () => ({
  ToolCallGroup: ({ name }: any) => <div data-testid="tool-call-group">{name}</div>,
}));

mock.module('@/components/PromptInput', () => ({
  PromptInput: () => <div data-testid="prompt-input" />,
}));

mock.module('motion/react', () => {
  const filterMotionProps = (props: any) =>
    Object.fromEntries(
      Object.entries(props).filter(
        ([k]) => !['initial', 'animate', 'transition', 'exit', 'layout'].includes(k),
      ),
    );
  const m = {
    div: ({ children, ...props }: any) => <div {...filterMotionProps(props)}>{children}</div>,
    span: ({ children, ...props }: any) => <span {...filterMotionProps(props)}>{children}</span>,
  };
  return {
    m,
    motion: m,
    AnimatePresence: ({ children }: any) => <>{children}</>,
    useReducedMotion: () => false,
  };
});

mock.module('react-markdown', () => ({
  default: ({ children }: any) => <div>{children}</div>,
}));

mock.module('remark-gfm', () => ({
  default: [],
}));

const { ThreadView } = await import('@/components/ThreadView');
const { withProjects } = await import('@/data/projects/testing');
const { buildThreadWithMessages } = await import('@/data/threads/testing');
const { useAppStore } = await import('@/stores/app-store');
const { useThreadStore } = await import('@/stores/thread-store');

// ── Setup ───────────────────────────────────────────────────────

beforeEach(() => {
  useThreadStore.setState({ threadDataById: {}, threadLoadFailedId: null });
  useAppStore.setState(
    withProjects({
      projects: [
        {
          id: 'p1',
          name: 'Test',
          path: '/tmp/test',
          userId: 'user-1',
          createdAt: '',
          sortOrder: 0,
        },
      ],
      selectedProjectId: 'p1',
      selectedThreadId: null,
      activeThread: null,
      newThreadProjectId: null,
    }),
  );
  vi.clearAllMocks();
});

// ── Tests ───────────────────────────────────────────────────────

describe('ThreadView', () => {
  test('does not mark a direct thread route ready until its payload is loaded', async () => {
    const onReady = vi.fn();
    renderWithProviders(<ThreadView onReady={onReady} />, {
      route: '/projects/p1/threads/t1',
      threadId: 't1',
    });

    expect(onReady).not.toHaveBeenCalled();

    const thread = buildThreadWithMessages({
      id: 't1',
      projectId: 'p1',
      title: 'Test Thread',
      status: 'completed',
      cost: 0,
      messages: [],
    });
    act(() =>
      useThreadStore.setState({
        selectedThreadId: 't1',
        activeThread: thread,
        threadDataById: { t1: thread },
      }),
    );

    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
  });

  test('falls back to the regular empty screen when the thread fails to load', async () => {
    const onReady = vi.fn();
    localStorage.setItem('funny_last_route', '/projects/p1/threads/gone');
    useAppStore.setState(withProjects({ projects: [], selectedProjectId: null }));
    renderWithProviders(<ThreadView onReady={onReady} />, {
      route: '/projects/p1/threads/gone',
      threadId: 'gone',
    });
    expect(screen.getByTestId('thread-loading-placeholder')).toBeInTheDocument();

    act(() => useThreadStore.setState({ threadLoadFailedId: 'gone' }));

    // The existing "add a project" screen, not a spinner that never ends.
    expect(screen.getByTestId('thread-empty-add-project')).toBeInTheDocument();
    expect(screen.queryByTestId('thread-loading-placeholder')).not.toBeInTheDocument();
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
    // The root path must not restore the dead route.
    expect(localStorage.getItem('funny_last_route')).toBeNull();
  });

  test('keeps the submitted prompt in the conversation layout while a new thread loads', () => {
    renderWithProviders(<ThreadView />, {
      route: {
        pathname: '/projects/p1/threads/t-new',
        state: {
          pendingPrompt: 'Fix the bug',
          pendingMetadata: { model: 'gpt-5', permissionMode: 'auto', effort: 'medium' },
        },
      },
      threadId: 't-new',
    });
    expect(screen.getByTestId('thread-preparation-view')).toBeInTheDocument();
    expect(screen.getByText('Fix the bug')).toBeInTheDocument();
    expect(screen.getByText('thread.model.gpt-5 · Medium')).toBeInTheDocument();
    expect(screen.getByText('prompt.auto')).toBeInTheDocument();
    expect(screen.queryByTestId('thread-loading-placeholder')).not.toBeInTheDocument();
  });

  test('shows known message metadata while the worktree is setting up', () => {
    useAppStore.setState({
      selectedThreadId: 't1',
      activeThread: buildThreadWithMessages({
        id: 't1',
        projectId: 'p1',
        status: 'setting_up',
        initialPrompt: 'Prepare feature',
        model: 'gpt-5.2',
        permissionMode: 'auto',
        createdAt: new Date().toISOString(),
        messages: [],
        lastUserMessage: buildMessage({
          content: 'Prepare feature',
          model: 'gpt-6-astra',
          permissionMode: 'plan',
          effort: 'medium',
        }),
      }),
    });
    renderWithProviders(<ThreadView />, { route: '/projects/p1/threads/t1' });
    expect(screen.getByTestId('thread-preparation-view')).toBeInTheDocument();
    expect(screen.getByText('thread.model.gpt-6-astra · Medium')).toBeInTheDocument();
    expect(screen.getByText('prompt.plan')).toBeInTheDocument();
  });

  test('shows the user message images while the worktree is setting up', () => {
    useAppStore.setState({
      selectedThreadId: 't1',
      activeThread: buildThreadWithMessages({
        id: 't1',
        projectId: 'p1',
        status: 'setting_up',
        initialPrompt: 'What is in this screenshot?',
        createdAt: new Date().toISOString(),
        messages: [],
        lastUserMessage: buildMessage({
          content: 'What is in this screenshot?',
          images: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
          ],
        }),
      }),
    });
    renderWithProviders(<ThreadView />, { route: '/projects/p1/threads/t1' });
    expect(screen.getByRole('img', { name: 'Attachment 1' })).toHaveAttribute(
      'src',
      'data:image/png;base64,AAAA',
    );
  });

  test('shows empty state when no thread or project selected', () => {
    useAppStore.setState({ selectedProjectId: null });
    renderWithProviders(<ThreadView />);
    expect(screen.getByText('thread.selectOrCreate')).toBeInTheDocument();
  });

  test('shows new thread input when project is selected but no thread', () => {
    // With selectedProjectId set but no thread, shows NewThreadInput
    renderWithProviders(<ThreadView />);
    expect(screen.getByTestId('new-thread-input')).toBeInTheDocument();
  });

  // Closing a thread beside a board that fills the window must not build a
  // composer (and its editor) under the board, where nobody sees it.
  test('renders no composer while a board covers the center', () => {
    renderWithProviders(<ThreadView covered />);
    expect(screen.queryByTestId('new-thread-input')).toBeNull();
  });

  test('shows new thread input when newThreadProjectId is set', () => {
    useAppStore.setState({ newThreadProjectId: 'p1' });
    renderWithProviders(<ThreadView />);
    expect(screen.getByTestId('new-thread-input')).toBeInTheDocument();
  });

  test('renders user and assistant messages from active thread', () => {
    useAppStore.setState({
      selectedThreadId: 't1',
      activeThread: buildThreadWithMessages({
        id: 't1',
        projectId: 'p1',
        title: 'Test Thread',
        status: 'completed',
        cost: 0,
        messages: [
          { id: 'm1', threadId: 't1', role: 'user', content: 'Hello agent', timestamp: '' },
          { id: 'm2', threadId: 't1', role: 'assistant', content: 'Hello human', timestamp: '' },
        ],
      }),
    });

    renderWithProviders(<ThreadView />, { route: '/projects/p1/threads/t1' });

    // The user message text may appear in multiple places (message + sticky header)
    expect(screen.getAllByText('Hello agent').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Hello human').length).toBeGreaterThan(0);
  });

  test('shows tool call cards for messages with toolCalls', () => {
    useAppStore.setState({
      selectedThreadId: 't1',
      activeThread: buildThreadWithMessages({
        id: 't1',
        projectId: 'p1',
        title: 'Test Thread',
        status: 'completed',
        cost: 0,
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            role: 'assistant',
            content: 'Let me read that file',
            timestamp: '',
            toolCalls: [
              {
                id: 'tc1',
                messageId: 'm1',
                name: 'Read',
                input: '{"file":"test.ts"}',
                output: 'file contents',
              },
            ],
          },
        ],
      }),
    });

    renderWithProviders(<ThreadView />, { route: '/projects/p1/threads/t1' });

    // ToolCallCard mock renders the tool name
    expect(screen.getByText('Read')).toBeInTheDocument();
  });

  test('shows running indicator when status is running', () => {
    useAppStore.setState({
      selectedThreadId: 't1',
      activeThread: buildThreadWithMessages({
        id: 't1',
        projectId: 'p1',
        title: 'Test Thread',
        status: 'running',
        cost: 0,
        messages: [],
      }),
    });

    renderWithProviders(<ThreadView />, { route: '/projects/p1/threads/t1' });
    expect(screen.getByText('thread.agentWorking')).toBeInTheDocument();
  });

  test('shows result card when thread completed with resultInfo', () => {
    useAppStore.setState({
      selectedThreadId: 't1',
      activeThread: {
        ...buildThreadWithMessages({
          id: 't1',
          projectId: 'p1',
          title: 'Test Thread',
          status: 'completed',
          cost: 0.05,
        }),
        resultInfo: { status: 'completed', cost: 0.05, duration: 1200 },
      },
    });

    renderWithProviders(<ThreadView />, { route: '/projects/p1/threads/t1' });
    expect(screen.getByTestId('agent-result-card')).toBeInTheDocument();
  });

  test('shows generic waiting actions when status is waiting without reason', () => {
    useAppStore.setState({
      selectedThreadId: 't1',
      activeThread: buildThreadWithMessages({
        id: 't1',
        projectId: 'p1',
        title: 'Test Thread',
        status: 'waiting',
        cost: 0,
        messages: [],
      }),
    });

    renderWithProviders(<ThreadView />, { route: '/projects/p1/threads/t1' });
    expect(screen.getByText('thread.acceptContinue')).toBeInTheDocument();
  });
});
