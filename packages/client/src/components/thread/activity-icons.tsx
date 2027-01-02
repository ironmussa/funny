import { AlarmClock, Mail, SquareTerminal, type LucideProps } from 'lucide-react';

import { cn } from '@/lib/utils';

/**
 * The icons of what a thread has going, each with its one color. Draw them with
 * these wherever they show (the rows, their card, the conversation, the queue,
 * the activity panel), so an icon never changes color from one place to another.
 */

/** A running command (`funny_run_command`, an agent's background task). */
export function CommandIcon({ className, ...props }: LucideProps) {
  return (
    <SquareTerminal
      aria-hidden="true"
      {...props}
      className={cn('text-status-info shrink-0', className)}
    />
  );
}

/** A watcher (`funny_watch`): the agent wakes up later. */
export function WatcherIcon({ className, ...props }: LucideProps) {
  return (
    <AlarmClock
      aria-hidden="true"
      {...props}
      className={cn('text-status-warning shrink-0', className)}
    />
  );
}

/** Another thread's message that waits for the owner. */
export function HeldMessageIcon({ className, ...props }: LucideProps) {
  return <Mail {...props} className={cn('text-status-warning shrink-0', className)} />;
}
