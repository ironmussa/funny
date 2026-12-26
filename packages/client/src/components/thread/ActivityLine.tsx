import type { ReactNode } from 'react';

/**
 * One line of the lists of what a thread has going (action runs, background
 * jobs, watchers), in the row's popovers and its card: an icon, what it is, and
 * its state and time at the end. Every line of those lists has the same text
 * size, so secondary text is muted, never smaller.
 */
export function ActivityLine({
  icon,
  state,
  children,
}: {
  icon: ReactNode;
  /** The state and time: never cut, unlike what comes before it. */
  state: ReactNode;
  children: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <span className="text-muted-foreground ml-2 shrink-0 tabular-nums">{state}</span>
    </span>
  );
}
