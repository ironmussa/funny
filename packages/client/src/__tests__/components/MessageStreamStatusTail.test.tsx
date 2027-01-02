import { describe, expect, setSystemTime, spyOn, test, vi } from 'bun:test';

import type { Job } from '@funny/shared';
import { act, fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';

import { ThreadCommandsDock } from '@/components/thread/CommandWaiting';
import { MessageStreamStatusTail } from '@/components/thread/MessageStreamStatusTail';
import { TooltipProvider } from '@/components/ui/tooltip';
import { seedBackgroundActivity } from '@/data/background/testing';
import { jobsApi } from '@/lib/api/jobs';
import { useAgentActivityStore } from '@/stores/agent-activity-store';
import { useAgentStartupStore } from '@/stores/agent-startup-store';
import { markTurnEnded, markTurnOpen } from '@/stores/open-turn-store';
import { useRunnerStatusStore } from '@/stores/runner-status-store';
import { useThreadStore } from '@/stores/thread-store';

const render = (ui: ReactElement) => rtlRender(<TooltipProvider>{ui}</TooltipProvider>);

const baseProps = {
  status: 'idle',
  isRunning: false,
  isExternal: false,
  compact: false,
  model: 'test-model',
  permissionMode: 'default',
  // SAFETY: i18next's TFunction is branded; the component calls t(key),
  // t(key, fallback) or t(key, options), and only a string fallback is text.
  t: ((key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key)) as any,
  onSend: vi.fn(),
  onPermissionApprove: vi.fn(),
  onPermissionAlwaysAllow: vi.fn(),
  onPermissionDeny: vi.fn(),
};

describe('MessageStreamStatusTail', () => {
  test('passes the completion time and copy action into the result card', () => {
    const { container } = render(
      <MessageStreamStatusTail
        {...baseProps}
        status="completed"
        completedAt="2026-10-30T20:42:00.000Z"
        copyThreadId="thread-1"
        resultInfo={{ status: 'completed', cost: 0, duration: 0 }}
      />,
    );
    expect(container.querySelector('time')).toHaveAttribute('datetime', '2026-10-30T20:42:00.000Z');
    expect(screen.getByRole('button', { name: 'Copy latest prompt and response' })).toBeEnabled();
  });

  test('shows why the last turn failed after a reload, from what the turn recorded', () => {
    useThreadStore.setState({
      threadDataById: {
        // SAFETY: the card reads only the thread's events.
        'thread-1': {
          threadEvents: [
            {
              id: 'e1',
              threadId: 'thread-1',
              type: 'turn_outcome',
              data: JSON.stringify({
                userMessageId: 'u1',
                status: 'failed',
                completedAt: '2026-10-30T20:42:00.000Z',
                error: 'Grok is turned off',
              }),
              createdAt: '2026-10-30T20:42:00.000Z',
            },
          ],
        } as any,
      },
    });
    try {
      render(
        <MessageStreamStatusTail
          {...baseProps}
          status="failed"
          turnId="u1"
          copyThreadId="thread-1"
          resultInfo={{ status: 'failed', cost: 0, duration: 0 }}
        />,
      );
      expect(screen.getByText('Grok is turned off')).toBeInTheDocument();
    } finally {
      act(() => useThreadStore.setState({ threadDataById: {} }));
    }
  });

  test('says it is reconnecting while the runner is offline mid-turn', () => {
    useRunnerStatusStore.getState().setStatus('offline');
    try {
      render(<MessageStreamStatusTail {...baseProps} status="running" isRunning />);
      expect(screen.getByText('thread.reconnectingRunner')).toBeInTheDocument();
      expect(screen.queryByText(/^Agent is working for /)).toBeNull();
    } finally {
      act(() => useRunnerStatusStore.getState().reset());
    }
  });

  test('says the agent is working while the runner is online', () => {
    useRunnerStatusStore.getState().setStatus('online');
    try {
      render(<MessageStreamStatusTail {...baseProps} status="running" isRunning />);
      expect(screen.getByText(/^Agent is working for /)).toBeInTheDocument();
    } finally {
      act(() => useRunnerStatusStore.getState().reset());
    }
  });

  test('names the step of the agent start until its first answer', () => {
    useRunnerStatusStore.getState().setStatus('online');
    useAgentStartupStore.getState().record('thread-1', {
      phase: 'hooks',
      hookEvent: 'SessionStart',
      hooksDone: 1,
      hooksTotal: 4,
    });
    try {
      render(
        <MessageStreamStatusTail
          {...baseProps}
          status="running"
          isRunning
          copyThreadId="thread-1"
        />,
      );
      expect(screen.getByText('thread.startup.hooks')).toBeInTheDocument();
      expect(screen.queryByText(/^Agent is working for /)).toBeNull();

      act(() => useAgentStartupStore.getState().clear('thread-1'));
      expect(screen.getByText(/^Agent is working for /)).toBeInTheDocument();
    } finally {
      act(() => {
        useAgentStartupStore.getState().clear('thread-1');
        useRunnerStatusStore.getState().reset();
      });
    }
  });

  test('says how long the oldest running hook has run, never which hook', () => {
    useRunnerStatusStore.getState().setStatus('online');
    useAgentStartupStore.getState().record('thread-1', {
      phase: 'hooks',
      hookEvent: 'SessionStart',
      hooksDone: 3,
      hooksTotal: 4,
      hookWaitMs: 25_000,
    });
    try {
      render(
        <MessageStreamStatusTail
          {...baseProps}
          status="running"
          isRunning
          copyThreadId="thread-1"
        />,
      );
      expect(screen.getByText('thread.startup.hooksRunning')).toBeInTheDocument();
    } finally {
      act(() => {
        useAgentStartupStore.getState().clear('thread-1');
        useRunnerStatusStore.getState().reset();
      });
    }
  });

  test('says what the model is producing, over the start step, until it is cleared', () => {
    useRunnerStatusStore.getState().setStatus('online');
    useAgentStartupStore.getState().record('thread-1', { phase: 'requesting' });
    useAgentActivityStore.getState().record('thread-1', {
      phase: 'tool_input',
      toolName: 'Write',
      chars: 0,
    });
    try {
      render(
        <MessageStreamStatusTail
          {...baseProps}
          status="running"
          isRunning
          copyThreadId="thread-1"
        />,
      );
      expect(screen.getByText('thread.activity.tool_input')).toBeInTheDocument();

      act(() => useAgentActivityStore.getState().clear('thread-1'));
      expect(screen.getByText('thread.startup.requesting')).toBeInTheDocument();
    } finally {
      act(() => {
        useAgentActivityStore.getState().clear('thread-1');
        useAgentStartupStore.getState().clear('thread-1');
        useRunnerStatusStore.getState().reset();
      });
    }
  });

  test('does not show a start step of another thread', () => {
    useRunnerStatusStore.getState().setStatus('online');
    useAgentStartupStore.getState().record('thread-2', { phase: 'launching' });
    try {
      render(
        <MessageStreamStatusTail
          {...baseProps}
          status="running"
          isRunning
          copyThreadId="thread-1"
        />,
      );
      expect(screen.getByText(/^Agent is working for /)).toBeInTheDocument();
    } finally {
      act(() => {
        useAgentStartupStore.getState().clear('thread-2');
        useRunnerStatusStore.getState().reset();
      });
    }
  });

  test('renders running externally as a static status', () => {
    const { container } = render(
      <MessageStreamStatusTail {...baseProps} status="running" isRunning isExternal />,
    );

    expect(screen.getByText('Running externally...')).toBeInTheDocument();
    expect(container.querySelector('[class*="animate-"]')).toBeNull();
  });

  test('renders waiting for response without pulse animation', () => {
    const { container } = render(
      <MessageStreamStatusTail {...baseProps} status="waiting" waitingReason="question" />,
    );

    expect(screen.getByText('thread.waitingForResponse')).toBeInTheDocument();
    expect(container.querySelector('.animate-pulse')).toBeNull();
  });

  test('preserves the previous thinking effort when continuing an interrupted run', () => {
    const onSend = vi.fn();
    render(
      <MessageStreamStatusTail
        {...baseProps}
        status="interrupted"
        effort="medium"
        onSend={onSend}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(onSend).toHaveBeenCalledWith('Continue', {
      model: 'test-model',
      mode: 'default',
      effort: 'medium',
    });
  });

  test('uses the live PromptInput selection when continuing a failed run', () => {
    const onSend = vi.fn();
    const promptSelectionRef = {
      current: {
        provider: 'codex',
        model: 'gpt-5.4',
        mode: 'autoEdit',
        effort: 'high',
      },
    };
    render(
      <MessageStreamStatusTail
        {...baseProps}
        status="failed"
        model="opus"
        permissionMode="plan"
        effort="low"
        resultInfo={{ status: 'failed', cost: 0, duration: 1000, error: 'Rate limit exceeded' }}
        promptSelectionRef={promptSelectionRef}
        onSend={onSend}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(onSend).toHaveBeenCalledWith('Continue', {
      provider: 'codex',
      model: 'gpt-5.4',
      mode: 'autoEdit',
      effort: 'high',
    });
  });

  test('uses the live PromptInput selection when retrying a provider error', () => {
    const onSend = vi.fn();
    const promptSelectionRef = {
      current: {
        provider: 'claude',
        model: 'sonnet',
        mode: 'auto',
        effort: 'medium',
      },
    };
    render(
      <MessageStreamStatusTail
        {...baseProps}
        status="waiting"
        waitingReason="provider_error"
        model="opus"
        permissionMode="default"
        promptSelectionRef={promptSelectionRef}
        onSend={onSend}
      />,
    );

    fireEvent.click(screen.getByTestId('provider-error-retry'));

    expect(onSend).toHaveBeenCalledWith('Continue', {
      provider: 'claude',
      model: 'sonnet',
      mode: 'auto',
      effort: 'medium',
    });
  });

  test('keeps a structured request actionable after its always decision fails', async () => {
    const onPermissionDecision = vi.fn().mockRejectedValue(new Error('rule persistence failed'));
    render(
      <MessageStreamStatusTail
        {...baseProps}
        status="waiting"
        waitingReason="permission"
        permissionApprovalCapability={{
          kind: 'structured',
          transport: 'codex-acp',
        }}
        pendingPermissionRequest={{
          requestId: '7dc36c85-8577-4b86-83f5-872392d331ed',
          threadId: 'thread-1',
          runId: 'run-1',
          transport: 'codex-acp',
          toolCallId: 'tool-1',
          toolName: 'Bash',
          toolInput: '{"command":"git status"}',
          canAlwaysAllow: true,
          canDeny: true,
          requestedAt: '2026-07-13T00:00:00.000Z',
        }}
        onPermissionDecision={onPermissionDecision}
      />,
    );

    const always = screen.getByTestId('permission-approve-always');
    fireEvent.click(always);
    await waitFor(() =>
      expect(onPermissionDecision).toHaveBeenCalledWith(
        '7dc36c85-8577-4b86-83f5-872392d331ed',
        'allow_always',
      ),
    );
    await waitFor(() => expect(screen.getByTestId('permission-approve-once')).not.toBeDisabled());
  });

  test('shows provider errors even when a previous Codex run cannot approve interactively', () => {
    const onSend = vi.fn();
    render(
      <MessageStreamStatusTail
        {...baseProps}
        status="waiting"
        waitingReason="provider_error"
        model="opus-5.5"
        onSend={onSend}
        permissionApprovalCapability={{
          kind: 'unavailable',
          reason: 'codex-sdk-no-interactive-approval',
        }}
      />,
    );

    expect(screen.getByTestId('provider-error-card')).toBeInTheDocument();
    expect(screen.queryByTestId('codex-sdk-approval-unavailable')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('provider-error-retry'));
    expect(onSend).toHaveBeenCalledWith('Continue', { model: 'opus-5.5', mode: 'default' });
  });

  test('still explains unavailable approvals for a Codex permission wait', () => {
    render(
      <MessageStreamStatusTail
        {...baseProps}
        status="waiting"
        waitingReason="permission"
        permissionApprovalCapability={{
          kind: 'unavailable',
          reason: 'codex-sdk-no-interactive-approval',
        }}
      />,
    );

    expect(screen.getByTestId('codex-sdk-approval-unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('provider-error-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('permission-approve-once')).not.toBeInTheDocument();
  });

  test('explains a lost ACP continuation without rendering an approval card', () => {
    render(
      <MessageStreamStatusTail
        {...baseProps}
        status="waiting"
        waitingReason="provider_error"
        permissionRecoveryReason="runner_lost"
        permissionApprovalCapability={{
          kind: 'unavailable',
          reason: 'codex-sdk-no-interactive-approval',
        }}
      />,
    );

    expect(screen.getByTestId('permission-continuation-lost')).toBeInTheDocument();
    expect(screen.queryByTestId('provider-error-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('permission-approve-once')).not.toBeInTheDocument();
    expect(screen.queryByTestId('codex-sdk-approval-unavailable')).not.toBeInTheDocument();
  });

  test('shows the seconds elapsed since the turn started while the agent works', () => {
    vi.useFakeTimers();
    try {
      setSystemTime(new Date('2026-11-17T10:00:12.000Z'));
      render(
        <MessageStreamStatusTail
          {...baseProps}
          status="running"
          isRunning
          turnStartedAt="2026-11-17T10:00:00.000Z"
        />,
      );
      expect(screen.getByTestId('agent-working-elapsed')).toHaveTextContent(
        'Agent is working for 12s',
      );

      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(screen.getByTestId('agent-working-elapsed')).toHaveTextContent(
        'Agent is working for 15s',
      );
    } finally {
      vi.useRealTimers();
      setSystemTime();
    }
  });
});

describe('a thread whose background command is still running', () => {
  const runningJob: Job = {
    id: 'job-1',
    threadId: 'thread-1',
    userId: 'u1',
    command: 'sdkmanager system-images',
    cwd: null,
    label: 'download image',
    pid: 42,
    logPath: '/jobs/job-1/log',
    exitPath: '/jobs/job-1/exit',
    status: 'running',
    exitCode: null,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const withJob = (status: string) => {
    const reads = spyOn(jobsApi, 'readLog').mockImplementation(() =>
      okAsync({ output: '', offset: 0, size: 0, status: 'running', exitCode: null }),
    );
    seedBackgroundActivity({ jobs: [runningJob] });
    render(
      <MemoryRouter>
        <MessageStreamStatusTail {...baseProps} status={status} copyThreadId="thread-1" />
        <ThreadCommandsDock threadId="thread-1" />
      </MemoryRouter>,
    );
    return () => {
      reads.mockRestore();
      seedBackgroundActivity({});
    };
  };

  test('stored as running by the runner, it shows the agent line and the command', () => {
    const reads = spyOn(jobsApi, 'readLog').mockImplementation(() =>
      okAsync({ output: '', offset: 0, size: 0, status: 'running', exitCode: null }),
    );
    seedBackgroundActivity({ jobs: [runningJob] });
    try {
      render(
        <MemoryRouter>
          <MessageStreamStatusTail
            {...baseProps}
            status="running"
            isRunning
            copyThreadId="thread-1"
          />
          <ThreadCommandsDock threadId="thread-1" />
        </MemoryRouter>,
      );
      expect(screen.getByText(/^Agent is working for /)).toBeInTheDocument();
      expect(screen.getByTestId('command-waiting')).toBeInTheDocument();
    } finally {
      reads.mockRestore();
      seedBackgroundActivity({});
    }
  });

  test('while the turn of the agent is open, the running command still shows at the end', () => {
    const reads = spyOn(jobsApi, 'readLog').mockImplementation(() =>
      okAsync({ output: '', offset: 0, size: 0, status: 'running', exitCode: null }),
    );
    seedBackgroundActivity({ jobs: [runningJob] });
    markTurnOpen('thread-1');
    try {
      render(
        <MemoryRouter>
          <MessageStreamStatusTail
            {...baseProps}
            status="running"
            isRunning
            copyThreadId="thread-1"
          />
          <ThreadCommandsDock threadId="thread-1" />
        </MemoryRouter>,
      );
      expect(screen.getByText(/^Agent is working for /)).toBeInTheDocument();
      expect(screen.getByTestId('command-waiting-job-1')).toBeInTheDocument();
    } finally {
      markTurnEnded('thread-1');
      reads.mockRestore();
      seedBackgroundActivity({});
    }
  });

  test('the agent own background task (a Bash in the background) shows at the end too', () => {
    const reads = spyOn(jobsApi, 'readLog').mockImplementation(() =>
      okAsync({ output: '', offset: 0, size: 0, status: 'running', exitCode: null }),
    );
    seedBackgroundActivity({ jobs: [{ ...runningJob, kind: 'agent_task', pid: null }] });
    markTurnOpen('thread-1');
    try {
      render(
        <MemoryRouter>
          <MessageStreamStatusTail
            {...baseProps}
            status="running"
            isRunning
            copyThreadId="thread-1"
          />
          <ThreadCommandsDock threadId="thread-1" />
        </MemoryRouter>,
      );
      expect(screen.getByTestId('command-waiting-job-1')).toBeInTheDocument();
      // It holds nothing: its agent waits for it, so there is no wait to stop.
      expect(screen.queryByTestId('command-waiting-release-job-1')).toBeNull();
    } finally {
      markTurnEnded('thread-1');
      reads.mockRestore();
      seedBackgroundActivity({});
    }
  });

  test('counts the time from the command, not from the latest message', () => {
    setSystemTime(new Date('2026-12-09T18:30:00.000Z'));
    const reads = spyOn(jobsApi, 'readLog').mockImplementation(() =>
      okAsync({ output: '', offset: 0, size: 0, status: 'running', exitCode: null }),
    );
    seedBackgroundActivity({
      jobs: [{ ...runningJob, startedAt: '2026-12-09T17:40:00.000Z' }],
    });
    try {
      render(
        <MemoryRouter>
          <MessageStreamStatusTail
            {...baseProps}
            status="running"
            isRunning
            copyThreadId="thread-1"
            turnStartedAt="2026-12-09T18:27:30.000Z"
          />
          <ThreadCommandsDock threadId="thread-1" />
        </MemoryRouter>,
      );
      // The first timer is the agent's line; a command's own line may follow it.
      expect(screen.getAllByTestId('agent-working-elapsed')[0]).toHaveTextContent(
        'Agent is working for 50m 0s',
      );
    } finally {
      reads.mockRestore();
      seedBackgroundActivity({});
      setSystemTime();
    }
  });

  test('a service (an emulator) does not keep the thread working', () => {
    const reads = spyOn(jobsApi, 'readLog').mockImplementation(() =>
      okAsync({ output: '', offset: 0, size: 0, status: 'running', exitCode: null }),
    );
    seedBackgroundActivity({ jobs: [{ ...runningJob, kind: 'service' }] });
    try {
      render(
        <MemoryRouter>
          <MessageStreamStatusTail {...baseProps} status="completed" copyThreadId="thread-1" />
          <ThreadCommandsDock threadId="thread-1" />
        </MemoryRouter>,
      );
      expect(screen.queryByText(/^Agent is working for /)).toBeNull();
      // It still runs, so its card stays at the end of the thread.
      expect(screen.getByTestId('command-waiting')).toBeTruthy();
    } finally {
      reads.mockRestore();
      seedBackgroundActivity({});
    }
  });

  test('does not say the agent works while it waits on the user', () => {
    const cleanup = withJob('waiting');
    try {
      expect(screen.queryByText(/^Agent is working for /)).toBeNull();
    } finally {
      cleanup();
    }
  });
});
