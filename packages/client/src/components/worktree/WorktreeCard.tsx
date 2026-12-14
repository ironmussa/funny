/**
 * The frame shared by the worktree cards of a conversation: the
 * `funny_move_to_worktree` card and the card of a thread created in a
 * worktree. A header (icon, title, time) over an ordered list of milestones,
 * each with its state and what it produced.
 */
import { FolderGit2 } from 'lucide-react';
import type { ReactNode } from 'react';

import type { GitProgressStep } from '@/components/GitProgressModal';
import { cn } from '@/lib/utils';

import { StepIcon } from './SetupSteps';

type StepStatus = GitProgressStep['status'];

export function WorktreeCardFrame({
  title,
  failed,
  displayTime,
  testId,
  children,
}: {
  title: string;
  failed: boolean;
  displayTime?: string | null;
  testId: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'max-w-full overflow-hidden rounded-lg border text-sm',
        failed ? 'border-destructive/50' : 'border-border',
      )}
      data-testid={testId}
      data-state={failed ? 'failed' : undefined}
    >
      <div className="flex items-center gap-2 px-3 py-1.5">
        <FolderGit2 className="icon-sm text-muted-foreground shrink-0" />
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-xs font-medium',
            failed && 'text-destructive',
          )}
        >
          {title}
        </span>
        {displayTime && (
          <span className="text-muted-foreground text-2xs shrink-0 tabular-nums">
            {displayTime}
          </span>
        )}
      </div>
      <ol className="border-border/40 space-y-2 border-t px-3 py-2">{children}</ol>
    </div>
  );
}

/** One thing the card's action does: its state, its title and what it produced. */
export function Milestone({
  status,
  title,
  testId,
  children,
}: {
  status: StepStatus;
  title: string;
  testId: string;
  children?: ReactNode;
}) {
  return (
    <li className="flex min-w-0 items-start gap-2" data-testid={testId} data-status={status}>
      <span className="mt-0.5 shrink-0">
        <StepIcon status={status} />
      </span>
      <div className="min-w-0 flex-1">
        <span
          className={cn(
            'text-xs font-medium',
            status === 'pending' && 'text-muted-foreground',
            status === 'failed' && 'text-destructive',
          )}
        >
          {title}
        </span>
        {children}
      </div>
    </li>
  );
}
