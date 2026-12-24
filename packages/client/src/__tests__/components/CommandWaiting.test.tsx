import { afterEach, describe, expect, spyOn, test, vi } from 'bun:test';

import type { Job } from '@funny/shared';
import { fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';

import { ThreadCommandsDock } from '@/components/thread/CommandWaiting';
import { MessageStreamStatusTail } from '@/components/thread/MessageStreamStatusTail';
import { TooltipProvider } from '@/components/ui/tooltip';
import { lastOutputLine } from '@/data/background/job-log';
import { seedBackgroundActivity } from '@/data/background/testing';
import { jobsApi } from '@/lib/api/jobs';
import { markTurnEnded, markTurnOpen } from '@/stores/open-turn-store';

// The waiting line opens the job's output in the terminal scope, which reads the route.
const render = (ui: ReactElement) =>
  rtlRender(
    <MemoryRouter>
      <TooltipProvider>{ui}</TooltipProvider>
    </MemoryRouter>,
  );

const job = (over: Partial<Job> = {}): Job => ({
  id: 'job-1',
  threadId: 'thread-1',
  userId: 'u1',
  command: 'sd apply b.yaml',
  cwd: null,
  label: 'activate',
  pid: 42,
  logPath: '/jobs/job-1/log',
  exitPath: '/jobs/job-1/exit',
  status: 'running',
  exitCode: null,
  startedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...over,
});

// The end of the stream with the commands dock that sits under it, above the composer.
const tail = (over: Record<string, unknown> = {}) => (
  <>
    <MessageStreamStatusTail
      status="completed"
      isRunning={false}
      isExternal={false}
      compact={false}
      model="test-model"
      permissionMode="default"
      copyThreadId="thread-1"
      completedAt="2026-12-09T04:23:21.000Z"
      resultInfo={{ status: 'completed', cost: 0, duration: 0 }}
      // SAFETY: i18next's TFunction is branded; the component only calls t(key, fallback).
      t={((key: string, fallback?: string) => fallback ?? key) as any}
      onSend={vi.fn()}
      onPermissionApprove={vi.fn()}
      onPermissionAlwaysAllow={vi.fn()}
      onPermissionDeny={vi.fn()}
      {...over}
    />
    <ThreadCommandsDock threadId="thread-1" />
  </>
);

function logReads(output: string) {
  return spyOn(jobsApi, 'readLog').mockImplementation(() =>
    okAsync({
      output,
      offset: output.length,
      size: output.length,
      status: 'running',
      exitCode: null,
    }),
  );
}

afterEach(() => {
  seedBackgroundActivity({});
});

describe('a thread whose turn ended with a background job running', () => {
  test('waits for the job, described in one line, instead of showing the run as finished', async () => {
    const reads = logReads('creating cluster\nrestore pod: BackOff (attempt 3)\n');
    try {
      seedBackgroundActivity({ jobs: [job()] });
      const { container } = render(tail());

      // The same card as the job's report: its label, and a spinner (not a badge) while it runs.
      const card = screen.getByTestId('command-waiting-job-1');
      expect(card).toHaveTextContent('activate');
      expect(card.querySelector('[data-testid="command-card-running"]')).not.toBeNull();
      expect(card.querySelector('[data-testid="command-card-status"]')).toBeNull();
      // The result card (its completion time) would say the run is over.
      expect(container.querySelector('time')).toBeNull();
      // Closed, only the description: no output, and nothing polls for it.
      expect(card).not.toHaveTextContent('restore pod');
      expect(reads).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('command-card-toggle'));
      await waitFor(() => expect(card).toHaveTextContent('restore pod: BackOff (attempt 3)'));
      // The whole output is one icon away, named for screen readers.
      expect(
        screen.getByTestId('command-waiting-open-job-1').getAttribute('aria-label'),
      ).toBeTruthy();
    } finally {
      reads.mockRestore();
    }
  });

  test('"don\'t wait" keeps the command running and stops waiting for it', async () => {
    const reads = logReads('booting\n');
    const release = spyOn(jobsApi, 'releaseJob').mockImplementation(() =>
      okAsync({ ok: true, job: job({ kind: 'service' }) }),
    );
    try {
      seedBackgroundActivity({ jobs: [job()] });
      render(tail());

      fireEvent.click(screen.getByTestId('command-waiting-release-job-1'));

      expect(release).toHaveBeenCalledWith('job-1');
      // A service never holds the thread, so there is nothing left to release;
      // the command still runs, so its card stays (regression: it went away).
      await waitFor(() => expect(screen.queryByTestId('command-waiting-release-job-1')).toBeNull());
      expect(screen.getByTestId('command-waiting-job-1')).toBeTruthy();
    } finally {
      release.mockRestore();
      reads.mockRestore();
    }
  });

  test('stop ends the command, and its card goes', async () => {
    const reads = logReads('running tests\n');
    const cancel = spyOn(jobsApi, 'cancelJob').mockImplementation(() =>
      okAsync({ ok: true, status: 'cancelled' as const }),
    );
    try {
      // A service too: nothing waits for it, but it still runs and can be stopped.
      seedBackgroundActivity({ jobs: [job(), job({ id: 'job-2', kind: 'service' })] });
      render(tail());
      fireEvent.click(screen.getByTestId('command-waiting-group-toggle'));

      expect(screen.getByTestId('command-waiting-stop-job-2')).toBeTruthy();
      fireEvent.click(screen.getByTestId('command-waiting-stop-job-1'));

      expect(cancel).toHaveBeenCalledWith('job-1');
      await waitFor(() => expect(screen.queryByTestId('command-waiting-job-1')).toBeNull());
      expect(screen.getByTestId('command-waiting-job-2')).toBeTruthy();
    } finally {
      cancel.mockRestore();
      reads.mockRestore();
    }
  });

  test("several commands fold into one group, like a tool's calls in the stream", () => {
    const reads = logReads('');
    try {
      const earlier = new Date(Date.now() - 60_000).toISOString();
      seedBackgroundActivity({
        jobs: [
          job({ startedAt: earlier, label: 'first hunt' }),
          job({ id: 'job-2', label: 'latest hunt' }),
        ],
      });
      render(tail());

      // Collapsed: one header with the count and the latest command, no cards.
      const group = screen.getByTestId('command-waiting-group');
      expect(group).toHaveTextContent('×2');
      expect(screen.getByTestId('tool-call-group-last-summary')).toHaveTextContent('latest hunt');
      expect(screen.queryByTestId('command-waiting-job-1')).toBeNull();

      // Open: every card, without repeating the tool's label.
      fireEvent.click(screen.getByTestId('command-waiting-group-toggle'));
      expect(screen.getByTestId('command-waiting-job-1')).toHaveTextContent('first hunt');
      expect(screen.getByTestId('command-waiting-job-2')).toBeInTheDocument();
    } finally {
      reads.mockRestore();
    }
  });

  test('shows the result once no job of the thread is running', () => {
    seedBackgroundActivity({
      jobs: [job({ status: 'exited', exitCode: 0 }), job({ id: 'job-2', threadId: 'other' })],
    });
    const { container } = render(tail());

    expect(screen.queryByTestId('command-waiting')).toBeNull();
    expect(container.querySelector('time')).not.toBeNull();
  });

  // The end of the thread shows a running command also while the agent's turn
  // is open: its card in the stream scrolls away while the agent works.
  test('while the agent is in a turn, the working line shows with the running command', () => {
    const reads = logReads('');
    try {
      seedBackgroundActivity({ jobs: [job()] });
      // The tab saw the agent start (`agent:status` running) and no result yet.
      markTurnOpen('thread-1');
      render(tail({ status: 'running', isRunning: true, resultInfo: undefined }));

      expect(screen.getByTestId('agent-working-indicator')).toBeInTheDocument();
      expect(screen.getByTestId('command-waiting-job-1')).toBeInTheDocument();
    } finally {
      markTurnEnded('thread-1');
      reads.mockRestore();
    }
  });

  test('once that turn ended with the command running, the thread is still running and shows the command', () => {
    const reads = logReads('');
    try {
      seedBackgroundActivity({ jobs: [job()] });
      markTurnOpen('thread-1');
      // The result of a held turn (`agent:result` with `held`).
      markTurnEnded('thread-1');
      render(tail({ status: 'running', isRunning: true, resultInfo: undefined }));

      expect(screen.getByTestId('agent-working-indicator')).toBeInTheDocument();
      expect(screen.getByTestId('command-waiting')).toBeInTheDocument();
    } finally {
      reads.mockRestore();
    }
  });
});

describe('lastOutputLine', () => {
  test.each([
    ['the last line with text', 'one\ntwo\n\n', 'two'],
    [
      'only the last state of a repainted progress line',
      'start\n10%\r55%\r100% done\n',
      '100% done',
    ],
    ['without colors', '\u001b[32mok\u001b[0m built\n', 'ok built'],
    ['null for no output', '\n  \n', null],
  ])('%s', (_name, text, expected) => {
    expect(lastOutputLine(text)).toBe(expected);
  });
});

// Regression: Minimal hides a collapsed card's outline, so the card pinned above
// the prompt had no frame. `tool-card-pinned` (globals.css) outlines the outer
// card; the DOM here has no stylesheet, so this checks what its selector matches.
describe('the outline of the commands pinned above the prompt', () => {
  const outlined = () => [
    ...document.querySelectorAll('.tool-card-pinned .tool-card-frame:not(.tool-card-frame *)'),
  ];

  test('is on the card of a single command', () => {
    seedBackgroundActivity({ jobs: [job()] });
    render(<ThreadCommandsDock threadId="thread-1" />);
    expect(outlined()).toEqual([screen.getByTestId('command-waiting-job-1')]);
  });

  test('is on the group alone, not on the cards inside it', () => {
    seedBackgroundActivity({ jobs: [job(), job({ id: 'job-2' })] });
    render(<ThreadCommandsDock threadId="thread-1" />);
    fireEvent.click(screen.getByTestId('command-waiting-group-toggle'));
    expect(screen.getByTestId('command-waiting-job-2')).toHaveClass('tool-card-frame');
    expect(outlined()).toEqual([screen.getByTestId('command-waiting-group')]);
  });
});
