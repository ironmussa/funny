import { expect, test } from 'bun:test';

import type { Job, Watcher } from '@funny/shared';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { ThreadCommandsDock } from '@/components/thread/CommandWaiting';
import {
  ThreadBackgroundList,
  ThreadWatcherIndicator,
} from '@/components/thread/ThreadWatcherIndicator';
import { TooltipProvider } from '@/components/ui/tooltip';
import { seedBackgroundActivity } from '@/data/background/testing';

const now = new Date().toISOString();

const job: Job = {
  id: 'j1',
  threadId: 't1',
  userId: 'u1',
  command: 'sleep 1',
  cwd: null,
  label: 'Measure',
  pid: 42,
  logPath: '/jobs/j1/log',
  exitPath: '/jobs/j1/exit',
  status: 'running',
  exitCode: null,
  startedAt: now,
  updatedAt: now,
};

// SAFETY: the lists read only these fields of a watcher.
const watcher = {
  id: 'w1',
  threadId: 't1',
  userId: 'u1',
  status: 'pending',
  label: 'Check CI',
  nextWakeAt: Date.now() + 60_000,
} as Watcher;

const iconClasses = (testId: string) =>
  screen.getByTestId(testId).querySelector('svg')?.getAttribute('class')?.split(' ');

test('an icon has the same color in the row, in its card and in the conversation', () => {
  seedBackgroundActivity({ jobs: [job], watchers: [watcher] });
  render(
    <MemoryRouter>
      <TooltipProvider>
        <ThreadWatcherIndicator threadId="t1" />
        <ThreadBackgroundList threadId="t1" onOpened={() => {}} />
        <ThreadCommandsDock threadId="t1" />
      </TooltipProvider>
    </MemoryRouter>,
  );
  for (const id of ['thread-job-indicator-t1', 'thread-job-tooltip-j1', 'command-waiting-open-j1'])
    expect(iconClasses(id)).toContain('text-status-info');
  for (const id of ['thread-watcher-indicator-t1', 'thread-watcher-w1'])
    expect(iconClasses(id)).toContain('text-status-warning');
});
