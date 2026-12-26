import type { TFunction } from 'i18next';

import { cn } from '@/lib/utils';

import type { RunShownState } from './use-run-state';

const DOT_CLASS: Record<RunShownState, string> = {
  checking: 'bg-thread-dot-info/50 animate-pulse',
  running: 'bg-thread-dot-info animate-pulse',
  waiting: 'bg-thread-icon-waiting',
  completed: 'bg-thread-dot-completed',
  failed: 'bg-thread-dot-stopped',
  archived: 'bg-muted-foreground',
};

/** The run state's label, as the row's tooltip and the state filter show it. */
export function runStateLabel(t: TFunction, state: RunShownState): string {
  if (state === 'waiting') return t('thread.status.waiting');
  return t(`automationInbox.runState.${state}`);
}

/** A dot in the run state's color: blue and pulsing while it runs, yellow when it waits for the user, green done, red failed. */
export function RunStateDot({
  state,
  className,
  testId,
}: {
  state: RunShownState;
  className?: string;
  testId?: string;
}) {
  return (
    <span
      className={cn('block size-2 shrink-0 rounded-full', DOT_CLASS[state], className)}
      data-testid={testId}
      data-state={state}
    />
  );
}
