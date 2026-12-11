/**
 * Above the prompt of a thread whose worktree is being created: what the
 * runner is doing, step by step (`worktree:setup` events, kept per thread in
 * `setupProgressByThread`). It goes away when `worktree:setup_complete` clears
 * the steps; a failed step stays, with its error, so the user sees why.
 */
import { FolderGit2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { GitProgressStep } from '@/components/GitProgressModal';
import { cn } from '@/lib/utils';
import { useThreadStore } from '@/stores/thread-store';

import { SetupSteps } from './SetupSteps';

const NO_STEPS: GitProgressStep[] = [];

/** Whether the setup status shows, and how it ended: pure, for tests. */
export function worktreeSetupState(
  status: string | undefined,
  steps: GitProgressStep[],
): 'hidden' | 'running' | 'failed' {
  if (steps.some((step) => step.status === 'failed')) return 'failed';
  if (status === 'setting_up') return 'running';
  return 'hidden';
}

export function WorktreeSetupStatus({
  threadId,
  status,
}: {
  threadId: string;
  status: string | undefined;
}) {
  const { t } = useTranslation();
  const steps = useThreadStore((s) => s.setupProgressByThread[threadId] ?? NO_STEPS);
  const state = worktreeSetupState(status, steps);
  if (state === 'hidden') return null;
  const failed = state === 'failed';
  return (
    <div
      role="status"
      className={cn(
        'mx-auto mb-2 w-full max-w-3xl rounded-md border px-3 py-2',
        failed ? 'border-destructive/40 bg-destructive/5' : 'border-border bg-muted/30',
      )}
      data-testid="worktree-setup-status"
      data-state={state}
    >
      <div className="flex items-center gap-2">
        <FolderGit2
          className={cn('icon-sm shrink-0', failed ? 'text-destructive' : 'text-muted-foreground')}
        />
        <span className={cn('text-xs font-medium', failed && 'text-destructive')}>
          {failed
            ? t('thread.worktreeSetup.failed', 'Could not create the worktree')
            : t('thread.worktreeSetup.creating', 'Creating the worktree…')}
        </span>
      </div>
      <SetupSteps steps={steps} testId="worktree-setup-steps" />
    </div>
  );
}
