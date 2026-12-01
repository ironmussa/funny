/**
 * The card for a `funny_move_to_worktree` call: the agent moves its own thread
 * to a git worktree. While the tool runs, it follows the worktree's setup
 * steps live (the runner's `worktree:setup` events, kept per thread in
 * `setupProgressByThread`); once it returns, it shows the branch and the
 * worktree the thread now runs in, or why the move failed.
 */
import { Check, FolderGit2, Loader2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import type { GitProgressStep } from '@/components/GitProgressModal';
import { ProgressLoading } from '@/components/progress/progress-parts';
import { stripAnsi } from '@/lib/ansi-to-html';
import { cn } from '@/lib/utils';
import { useThreadId } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';

import { parseMcpResult } from './mcp-tool';

const NO_STEPS: GitProgressStep[] = [];

export interface WorktreeMoveResult {
  ok: boolean;
  branch: string | null;
  worktreePath: string | null;
  /** The result's text, shown when the move failed. */
  text: string;
}

/** What the tool answered: the `branch:` / `worktree:` lines of a move that worked. */
export function readWorktreeMoveResult(output: string | undefined): WorktreeMoveResult | null {
  if (!output) return null;
  const result = parseMcpResult(output);
  const text = result
    ? result.parts.map((part) => (part.kind === 'text' ? part.text : '')).join('\n')
    : output;
  const branch = /^branch: (\S+)$/m.exec(text)?.[1] ?? null;
  const worktreePath = /^worktree: (.+)$/m.exec(text)?.[1]?.trim() ?? null;
  const ok = !(result?.isError ?? false) && Boolean(branch && worktreePath);
  return { ok, branch, worktreePath, text };
}

function StepIcon({ status }: { status: GitProgressStep['status'] }) {
  if (status === 'completed') return <Check className="icon-sm text-status-success" />;
  if (status === 'running') return <Loader2 className="icon-sm text-primary animate-spin" />;
  if (status === 'failed') return <X className="icon-sm text-destructive" />;
  return <span className="icon-sm" />;
}

function SetupSteps({ steps }: { steps: GitProgressStep[] }) {
  return (
    <ol className="space-y-1" data-testid="worktree-move-steps">
      {steps.map((step) => (
        <li key={step.id} className="flex min-w-0 items-start gap-2">
          <span className="mt-0.5 shrink-0">
            <StepIcon status={step.status} />
          </span>
          <div className="min-w-0 flex-1">
            <span
              className={cn(
                'text-xs',
                step.status === 'completed' && 'text-muted-foreground',
                step.status === 'running' && 'text-foreground font-medium',
                step.status === 'failed' && 'text-destructive font-medium',
              )}
            >
              {step.label}
            </span>
            {step.error && (
              <pre className="bg-destructive/5 text-destructive/80 text-compact mt-0.5 max-h-40 overflow-auto rounded p-1.5 font-mono wrap-break-word whitespace-pre-wrap">
                {stripAnsi(step.error)}
              </pre>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

function MovedBody({ result }: { result: WorktreeMoveResult }) {
  const { t } = useTranslation();
  if (!result.ok) {
    return (
      <p className="text-destructive text-xs whitespace-pre-wrap" data-testid="worktree-move-error">
        {result.text}
      </p>
    );
  }
  return (
    <div className="space-y-1.5" data-testid="worktree-move-done">
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-muted-foreground shrink-0 text-xs">
          {t('tools.worktreeMove.branch', 'Branch')}
        </span>
        <BranchBadge branch={result.branch!} size="xs" />
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-muted-foreground shrink-0 text-xs">
          {t('tools.worktreeMove.path', 'Worktree')}
        </span>
        <span className="truncate font-mono text-xs" title={result.worktreePath!}>
          {result.worktreePath}
        </span>
      </div>
      <p className="text-muted-foreground text-xs">
        {t('tools.worktreeMove.resumes', 'The agent continues in the worktree.')}
      </p>
    </div>
  );
}

/** A `funny_move_to_worktree` call: its live setup steps, then where the thread runs now. */
export function WorktreeMoveCard({
  output,
  displayTime,
}: {
  output?: string;
  displayTime: string | null;
}) {
  const { t } = useTranslation();
  const threadId = useThreadId();
  const steps = useThreadStore((s) =>
    threadId ? (s.setupProgressByThread[threadId] ?? NO_STEPS) : NO_STEPS,
  );
  const result = readWorktreeMoveResult(output);
  const failed = result ? !result.ok : steps.some((step) => step.status === 'failed');

  let title = t('tools.worktreeMove.moving', 'Moving the thread to a worktree');
  if (result?.ok) title = t('tools.worktreeMove.moved', 'Thread moved to a worktree');
  else if (failed)
    title = t('tools.worktreeMove.failed', 'Could not move the thread to a worktree');

  return (
    <div
      className={cn(
        'max-w-full overflow-hidden rounded-lg border text-sm',
        failed ? 'border-destructive/50' : 'border-border',
      )}
      data-testid="worktree-move-card"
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
          <span className="text-muted-foreground/60 text-2xs shrink-0 tabular-nums">
            {displayTime}
          </span>
        )}
      </div>
      <div className="border-border/40 border-t px-3 py-2">
        {result ? (
          <MovedBody result={result} />
        ) : steps.length > 0 ? (
          <SetupSteps steps={steps} />
        ) : (
          <ProgressLoading
            label={t('tools.worktreeMove.starting', 'Creating the worktree…')}
            testId="worktree-move-starting"
          />
        )}
      </div>
    </div>
  );
}
