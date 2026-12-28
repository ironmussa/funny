import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import { useState, type ReactNode } from 'react';

import { buildProject, withProjects } from '@/data/projects/testing';
import { readThreadRow } from '@/data/threads/read';
import { useBranchPickerStore } from '@/stores/branch-picker-store';
import { useProjectStore } from '@/stores/project-store';
import { useUIStore } from '@/stores/ui-store';

import { mockT } from '../helpers/mock-i18n';
import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

const mockCreateThread = vi.fn().mockResolvedValue(true);
const mockNavigate = vi.fn();
const mockListMcpServers = (() => vi.fn())();
const mockCreateIdleThread = (() => vi.fn())();
const mockRunWorkflow = (() => vi.fn())();
const mockListThreads = (() => vi.fn())();

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const actualReactRouterDom = { ...(await import('react-router-dom')) };
mock.module('react-router-dom', () => {
  const actual = actualReactRouterDom;
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

mock.module('@/hooks/use-thread-creation', () => ({
  useThreadCreation: () => ({
    creating: false,
    createThread: mockCreateThread,
  }),
}));

mock.module('@/hooks/use-save-backlog-on-leave', () => ({
  useSaveBacklogOnLeave: () => ({
    blocker: { state: 'unblocked' },
    savingBacklog: false,
    handleSaveToBacklog: vi.fn(),
    handleDiscard: vi.fn(),
    handleCancel: vi.fn(),
  }),
}));

mock.module('@/hooks/use-branch-switch', () => ({
  useBranchSwitch: () => ({
    ensureBranch: vi.fn().mockResolvedValue(true),
    branchSwitchDialog: null,
  }),
}));

// The sandbox toggle and connection list load on mount; answer them here.
mock.module('@/lib/api/workflow-runs', () => ({ workflowRunsApi: { start: mockRunWorkflow } }));

mock.module('@/lib/api/infra', () => ({
  infraApi: {
    listInfraConnections: vi.fn(() => okAsync({ connections: [] })),
    getProjectSandbox: vi.fn(() => okAsync({ settings: null })),
  },
}));

mock.module('@/lib/api', async () => {
  const { okAsync: okAsyncResult } = await import('neverthrow');
  return {
    api: {
      // Nothing known yet: the full list is asked for.
      listKnownMcpServers: vi.fn(() => okAsyncResult({ servers: [], provisional: true })),
      listMcpServers: mockListMcpServers,
      createIdleThread: mockCreateIdleThread,
      listWorkflows: () => okAsyncResult({ workflows: [{ name: 'fusion', digest: 'd1' }] }),
      listThreads: mockListThreads,
      projectGetRemoteUrl: vi.fn().mockReturnValue(okAsyncResult({ remoteUrl: '' })),
    },
  };
});

/** The composer's own picks (provider, model, …) live in its local state. */
function MockModelPick() {
  const [model, setModel] = useState('project-default');
  return (
    <button type="button" data-testid="mock-pick-model" onClick={() => setModel('gemini')}>
      {model}
    </button>
  );
}

mock.module('@/components/PromptInput', () => ({
  PromptInput: (props: {
    onSubmit?: (
      prompt: string,
      opts: { model: string; mode: string; threadMode: string; sendToBacklog?: boolean },
    ) => void;
    onWorktreeModeChange?: (value: boolean) => void;
    onContentChange?: (hasContent: boolean, text: string) => void;
    onProviderChange?: (provider: string) => void;
    initialPrompt?: string;
    defaultThreadMode?: string;
    newThreadContextBar?: ReactNode;
  }) => (
    <div data-testid="mock-prompt-input" data-thread-mode={props.defaultThreadMode}>
      <MockModelPick />
      {props.newThreadContextBar ? (
        <div data-testid="new-thread-context-bar">{props.newThreadContextBar}</div>
      ) : null}
      {props.initialPrompt ? <span data-testid="initial-prompt">{props.initialPrompt}</span> : null}
      <button
        type="button"
        data-testid="mock-prompt-submit"
        onClick={() =>
          props.onSubmit?.('Build feature X', {
            model: 'gpt-5',
            mode: 'auto',
            threadMode: 'local',
          })
        }
      >
        Submit
      </button>
      <button
        type="button"
        data-testid="mock-backlog-submit"
        onClick={() =>
          props.onSubmit?.('Build feature X', {
            model: 'gpt-5',
            mode: 'auto',
            threadMode: 'local',
            sendToBacklog: true,
          })
        }
      >
        Backlog
      </button>
      <button
        type="button"
        data-testid="mock-workflow-submit"
        onClick={() =>
          props.onSubmit?.('>> fusion review this branch', {
            model: 'gpt-5',
            mode: 'auto',
            threadMode: 'local',
          })
        }
      >
        Workflow
      </button>
      <button
        type="button"
        data-testid="mock-worktree-toggle"
        onClick={() => props.onWorktreeModeChange?.(true)}
      >
        Worktree
      </button>
      <button
        type="button"
        data-testid="mock-content-change"
        onClick={() => props.onContentChange?.(true, 'Build feature X')}
      >
        Type
      </button>
      <button
        type="button"
        data-testid="mock-same-provider-model"
        onClick={() => props.onProviderChange?.('codex')}
      >
        Codex model
      </button>
      <button
        type="button"
        data-testid="mock-other-provider-model"
        onClick={() => props.onProviderChange?.('claude')}
      >
        Claude model
      </button>
    </div>
  ),
}));

// Imported after the mocks, which bun does not hoist.
const { NewThreadInput } = await import('@/components/thread/NewThreadInput');

describe('NewThreadInput', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListThreads.mockReturnValue(okAsync({ threads: [], total: 0 }));
    mockListMcpServers.mockReturnValue(okAsync({ servers: [] }));
    mockCreateIdleThread.mockReturnValue(
      okAsync({
        id: 'thread-workflow',
        projectId: 'p1',
        title: 'review this branch',
        status: 'idle',
      }),
    );
    mockRunWorkflow.mockReturnValue(okAsync({ state: 'started', runId: 'run-1' }));
    useUIStore.setState({
      newThreadIsScratch: false,
      newThreadProjectId: null,
      newThreadIdleOnly: false,
      composePrefillPrompt: null,
      newThreadIssueContext: null,
      activeDesignId: null,
    });
    useProjectStore.setState(
      withProjects({
        projects: [
          buildProject({ id: 'p1', name: 'My Project', path: '/repo', defaultMode: 'local' }),
        ],
        selectedProjectId: 'p1',
      }),
    );
    useBranchPickerStore.setState({
      branches: ['main', 'develop'],
      remoteBranches: [],
      defaultBranch: 'main',
      selectedBranch: 'main',
      currentBranch: 'main',
      loading: false,
    });
  });

  test('renders scratch compose UI when scratch mode is active', async () => {
    renderWithProviders(<NewThreadInput isScratchOverride />);
    await flushAsyncUpdates();

    expect(screen.getByTestId('new-thread-scratch')).toBeInTheDocument();
    expect(screen.getByTestId('new-thread-scratch-label')).toHaveTextContent('New scratch thread');
    expect(screen.getByTestId('new-thread-scratch-icon')).toHaveClass('lucide-notebook-pen');
    expect(screen.getByTestId('new-thread-scratch-prompt')).toBeInTheDocument();
  });

  test('renders project context bar for normal compose', async () => {
    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);
    await flushAsyncUpdates();

    expect(screen.getByTestId('new-thread-context-bar')).toBeInTheDocument();
    expect(screen.getByTestId('mock-prompt-input')).toBeInTheDocument();
    expect(screen.getByTestId('new-thread-branch-picker')).toBeInTheDocument();
  });

  test('uses the explicit new-thread project before the globally selected project', async () => {
    useUIStore.setState({ newThreadProjectId: 'p2' });
    useProjectStore.setState(
      withProjects({
        projects: [
          buildProject({
            id: 'p1',
            name: 'Project One',
            path: '/repo-one',
            defaultMode: 'local',
            defaultProvider: 'codex',
          }),
          buildProject({
            id: 'p2',
            name: 'Project Two',
            path: '/repo-two',
            defaultMode: 'local',
            defaultProvider: 'codex',
          }),
        ],
        selectedProjectId: 'p1',
      }),
    );

    renderWithProviders(<NewThreadInput />);

    await waitFor(() => {
      expect(mockListMcpServers).toHaveBeenCalledWith('/repo-two', 'codex', 'p2');
    });
  });

  test('shows issue context banner and allows dismiss', async () => {
    useUIStore.setState({
      newThreadIssueContext: { title: 'Bug #42', prompt: 'Fix it', branchName: 'issue-42' },
    });

    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);
    await flushAsyncUpdates();

    expect(screen.getByTestId('issue-context-banner')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('issue-context-dismiss'));
    await flushAsyncUpdates();
    expect(useUIStore.getState().newThreadIssueContext).toBeNull();
  });

  test('starts in worktree mode when asked, on a project whose default is local', async () => {
    const mode = () => screen.getByTestId('mock-prompt-input').getAttribute('data-thread-mode');
    const plain = renderWithProviders(<NewThreadInput projectIdOverride="p1" />);
    await flushAsyncUpdates();
    expect(mode()).toBe('local');
    plain.unmount();

    // A grid cell, which forgets its preset once the composer took it.
    const cell = renderWithProviders(
      <NewThreadInput projectIdOverride="p1" initialPrompt="Fix it" initialWorktree />,
    );
    cell.rerender(<NewThreadInput projectIdOverride="p1" />);
    await flushAsyncUpdates();
    expect(mode()).toBe('worktree');
    cell.unmount();

    // The project's own composer, continuing a read-only thread.
    useUIStore.setState({
      newThreadIssueContext: {
        title: 'Slow operations',
        prompt: 'Continue',
        branchName: '',
        worktree: true,
        continuesThread: true,
      },
    });
    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);
    await flushAsyncUpdates();
    expect(mode()).toBe('worktree');
    expect(screen.getByTestId('issue-context-banner')).toHaveTextContent(
      'readOnlyThread.continuing',
    );
  });

  test('uses compose prefill prompt once on mount', async () => {
    useUIStore.setState({ composePrefillPrompt: 'Prefilled prompt' });

    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);
    await flushAsyncUpdates();

    expect(screen.getByTestId('initial-prompt')).toHaveTextContent('Prefilled prompt');
    expect(useUIStore.getState().composePrefillPrompt).toBeNull();
  });

  test('keeps the loader pinned after a successful submit (no compose flash)', async () => {
    // Regression: the hook flips `creating` back to false as soon as the create
    // resolves, but react-router's URL commit (which unmounts this form) lands a
    // render later. The component must keep showing "Preparing…" — not flash the
    // empty compose form — until it unmounts.
    mockCreateThread.mockResolvedValueOnce(true);
    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);

    expect(screen.getByTestId('mock-prompt-input')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mock-prompt-submit'));

    await waitFor(() => expect(screen.getByTestId('new-thread-creating')).toBeInTheDocument());
    expect(screen.getByTestId('thread-preparation-view')).toBeInTheDocument();
    expect(screen.getByText('Build feature X')).toBeInTheDocument();
    expect(screen.getByText('gpt-5')).toBeInTheDocument();
    expect(screen.getByText('prompt.auto')).toBeInTheDocument();
    // The hidden composer stays mounted beside the loader's disabled one.
    expect(
      within(screen.getByTestId('new-thread-creating')).getByTestId('mock-prompt-submit'),
    ).toBeDisabled();
  });

  test('shows the conversation at once, and a failed create keeps the composer as it was', async () => {
    // Regression: the composer was unmounted while the create was in flight, so
    // a failed create brought it back with the project's default model instead
    // of the one the user picked.
    let finish!: (ok: boolean) => void;
    mockCreateThread.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    );
    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);
    fireEvent.click(screen.getByTestId('mock-pick-model'));
    expect(screen.getByTestId('mock-pick-model')).toHaveTextContent('gemini');

    fireEvent.click(screen.getByTestId('mock-prompt-submit'));

    expect(screen.getByTestId('thread-preparation-view')).toBeInTheDocument();
    expect(screen.getByText('Build feature X')).toBeInTheDocument();
    expect(screen.getByText('gpt-5')).toBeInTheDocument();
    expect(screen.getByText('prompt.auto')).toBeInTheDocument();
    // The hidden composer stays mounted beside the loader's disabled one.
    expect(
      within(screen.getByTestId('new-thread-creating')).getByTestId('mock-prompt-submit'),
    ).toBeDisabled();

    await act(async () => {
      finish(false);
    });

    expect(screen.queryByTestId('thread-preparation-view')).not.toBeInTheDocument();
    expect(screen.getByTestId('mock-pick-model')).toHaveTextContent('gemini');
    expect(screen.getByTestId('mock-prompt-submit')).not.toBeDisabled();
  });

  test('does NOT pin the loader for idle (backlog) submits', async () => {
    // Idle creates stay on this screen (no navigation), so the loader must not
    // stick — otherwise the compose form would be replaced by a stuck spinner.
    useUIStore.setState({ newThreadIdleOnly: true });
    mockCreateThread.mockResolvedValueOnce(true);
    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);

    fireEvent.click(screen.getByTestId('mock-prompt-submit'));

    await waitFor(() => expect(mockCreateThread).toHaveBeenCalled());
    // The loader shows while the request is in flight; what must not happen is
    // that it stays. Checking right after the call raced the resolution and
    // failed intermittently in CI; a pinned loader still times this out.
    await waitFor(() =>
      expect(screen.queryByTestId('new-thread-creating')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('mock-prompt-input')).toBeInTheDocument();
  });

  test('does NOT pin the loader when the "send to backlog" toggle is on', async () => {
    // Regression: the pin only looked at idle-only mode, so a backlog submit from
    // the normal compose form left "Preparing…" up as if the thread had started.
    mockCreateThread.mockResolvedValueOnce(true);
    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);

    fireEvent.click(screen.getByTestId('mock-backlog-submit'));

    await waitFor(() => expect(mockCreateThread).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByTestId('new-thread-creating')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('mock-prompt-input')).toBeInTheDocument();
  });

  test('creates an idle thread and runs workflow for >> invocations', async () => {
    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);

    fireEvent.click(screen.getByTestId('mock-workflow-submit'));

    await waitFor(() => {
      expect(mockCreateIdleThread).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 'p1',
          title: 'review this branch',
          mode: 'local',
          prompt: 'review this branch',
        }),
      );
    });
    await waitFor(() => expect(mockRunWorkflow).toHaveBeenCalled());
    expect(mockRunWorkflow).toHaveBeenCalledWith({
      id: 'thread-workflow',
      name: 'fusion',
      digest: 'd1',
      prompt: 'review this branch',
      inputs: undefined,
    });
    expect(mockCreateThread).not.toHaveBeenCalled();
  });

  test('opens a created thread without waiting for the sidebar refresh', async () => {
    let finishRefresh!: (result: unknown) => void;
    mockListThreads.mockReturnValueOnce(
      new Promise((resolve) => {
        finishRefresh = resolve;
      }),
    );
    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);
    fireEvent.click(screen.getByTestId('mock-workflow-submit'));

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/threads?thread=thread-workflow', {
        state: {
          pendingPrompt: expect.any(String),
          pendingMetadata: expect.objectContaining({
            model: 'gpt-5',
            permissionMode: 'auto',
            timestamp: expect.any(String),
          }),
        },
      }),
    );
    expect(mockListThreads).toHaveBeenCalled();
    await act(async () => {
      finishRefresh(await okAsync({ threads: [], total: 0 }));
    });
  });

  test('holds the created thread row before the sidebar refresh lands', async () => {
    // Regression: the thread was selected before its row existed, so the right
    // pane saw a thread with no project, reset, and blinked on the first prompt.
    let finishRefresh!: (result: unknown) => void;
    mockListThreads.mockReturnValueOnce(
      new Promise((resolve) => {
        finishRefresh = resolve;
      }),
    );
    mockCreateIdleThread.mockReturnValueOnce(
      okAsync({ id: 'thread-row-first', projectId: 'p1', title: 't', status: 'idle' }),
    );
    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);
    fireEvent.click(screen.getByTestId('mock-workflow-submit'));

    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    expect(readThreadRow('thread-row-first')?.projectId).toBe('p1');
    await act(async () => {
      finishRefresh(await okAsync({ threads: [], total: 0 }));
    });
  });

  test('keeps the right panel open when the created thread starts', async () => {
    // Regression: creating a thread used to close the open right panel.
    useUIStore.setState({ openPanels: { right: 'review' } });
    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);
    fireEvent.click(screen.getByTestId('mock-workflow-submit'));

    await waitFor(() => expect(mockNavigate).toHaveBeenCalled());
    expect(useUIStore.getState().openPanels.right).toBe('review');
  });

  test('does not navigate to the created thread after the form was abandoned', async () => {
    // Regression: Alt+N while "Preparing…" remounts the compose form. The old
    // in-flight create must not pull the user out of the fresh form.
    let finishCreate!: (result: unknown) => void;
    mockCreateIdleThread.mockReturnValueOnce(
      new Promise((resolve) => {
        finishCreate = resolve;
      }),
    );
    const { unmount } = renderWithProviders(<NewThreadInput projectIdOverride="p1" />);
    fireEvent.click(screen.getByTestId('mock-workflow-submit'));
    expect(screen.getByTestId('thread-preparation-view')).toBeInTheDocument();

    unmount();
    await act(async () => {
      finishCreate(
        await okAsync({ id: 'thread-workflow', projectId: 'p1', title: 't', status: 'idle' }),
      );
    });

    await waitFor(() => expect(mockRunWorkflow).toHaveBeenCalled());
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  test('shows the worktree branch preview as a powerline segment in worktree mode', async () => {
    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);
    await flushAsyncUpdates();

    fireEvent.click(screen.getByTestId('mock-content-change'));
    // Local mode: no preview.
    expect(screen.queryByTestId('worktree-preview')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mock-worktree-toggle'));

    const preview = screen.getByTestId('worktree-preview');
    expect(screen.getByTestId('new-thread-context')).toContainElement(preview);
    expect(preview).toHaveTextContent('my-project/build-feature-x-xxxxxx');
  });

  test('reloads available MCP servers only when the selected provider changes', async () => {
    useProjectStore.setState(
      withProjects({
        projects: [
          buildProject({
            id: 'p1',
            name: 'My Project',
            path: '/repo',
            defaultMode: 'local',
            defaultProvider: 'codex',
          }),
        ],
        selectedProjectId: 'p1',
      }),
    );

    renderWithProviders(<NewThreadInput projectIdOverride="p1" />);

    await waitFor(() => {
      expect(mockListMcpServers).toHaveBeenCalledWith('/repo', 'codex', 'p1');
    });
    expect(mockListMcpServers).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('mock-same-provider-model'));
    expect(mockListMcpServers).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('mock-other-provider-model'));
    await waitFor(() => {
      expect(mockListMcpServers).toHaveBeenCalledWith('/repo', 'claude', 'p1');
    });
    expect(mockListMcpServers).toHaveBeenCalledTimes(2);
  });
});
