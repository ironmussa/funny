/**
 * The steps of a worktree's setup (the runner's `worktree:setup` events), each
 * with its state and, when it failed, its error. Shared by the
 * `funny_move_to_worktree` card and the status shown while a new worktree
 * thread is being prepared.
 */
import { Check, X } from 'lucide-react';

import type { GitProgressStep } from '@/components/GitProgressModal';
import { Spinner } from '@/components/ui/spinner';
import { stripAnsi } from '@/lib/ansi-to-html';
import { cn } from '@/lib/utils';

type StepStatus = GitProgressStep['status'];

type StepIconSize = 'icon-xs' | 'icon-sm';
const STEP_SPINNER_SIZE = { 'icon-xs': 'xs', 'icon-sm': 'sm' } as const;

export function StepIcon({
  status,
  size = 'icon-sm',
}: {
  status: StepStatus;
  size?: StepIconSize;
}) {
  if (status === 'completed') return <Check className={cn(size, 'text-status-success')} />;
  if (status === 'running') return <Spinner size={STEP_SPINNER_SIZE[size]} tone="primary" />;
  if (status === 'failed') return <X className={cn(size, 'text-status-error')} />;
  return (
    <span
      className={cn(size, 'border-muted-foreground/40 inline-block rounded-full border')}
      aria-hidden
    />
  );
}

export function SetupSteps({
  steps,
  testId = 'worktree-move-steps',
}: {
  steps: GitProgressStep[];
  testId?: string;
}) {
  if (steps.length === 0) return null;
  return (
    <ol className="mt-1 space-y-0.5" data-testid={testId}>
      {steps.map((step) => (
        <li key={step.id} className="flex min-w-0 items-start gap-1.5">
          <span className="mt-0.5 shrink-0">
            <StepIcon status={step.status} size="icon-xs" />
          </span>
          <div className="min-w-0 flex-1">
            <span
              className={cn(
                'text-compact',
                step.status === 'completed' && 'text-muted-foreground',
                step.status === 'running' && 'text-foreground',
                step.status === 'failed' && 'text-status-error',
              )}
            >
              {step.label}
            </span>
            {step.error && (
              <pre className="bg-status-error/5 text-status-error/80 text-compact mt-0.5 max-h-40 overflow-auto rounded p-1.5 font-mono wrap-break-word whitespace-pre-wrap">
                {stripAnsi(step.error)}
              </pre>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
