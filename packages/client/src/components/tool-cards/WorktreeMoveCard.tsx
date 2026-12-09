/**
 * The card for a `funny_move_to_worktree` call: the agent moves its own thread
 * to a git worktree. It shows the two things the tool does, in order:
 *
 * 1. Create the worktree: its setup steps live (the runner's `worktree:setup`
 *    events, kept per thread in `setupProgressByThread`) while there are any,
 *    which goes on after the tool returns (the setup commands run once the
 *    thread has moved); after `worktree:setup_complete` clears them, the steps
 *    the result lists. Once the tool returns, the worktree's path.
 * 2. Move the thread to it: done when the tool returns, with the branch the
 *    thread is now on.
 *
 * A refused or failed move shows why under the step that failed. A move lists
 * the files whose uncommitted changes went with the thread, and the ones that
 * stayed in the project checkout with why.
 */
import { Check, FolderGit2, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import type { GitProgressStep } from '@/components/GitProgressModal';
import { Spinner } from '@/components/ui/spinner';
import { WithTooltip } from '@/components/ui/tooltip';
import { stripAnsi } from '@/lib/ansi-to-html';
import { cn } from '@/lib/utils';
import { useThreadId } from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';

import { parseMcpResult } from './mcp-tool';

const NO_STEPS: GitProgressStep[] = [];

type StepStatus = GitProgressStep['status'];

interface WorktreeMoveResult {
  ok: boolean;
  branch: string | null;
  worktreePath: string | null;
  /** The worktree's setup steps as they ended (`step: <status> <label>` lines). */
  steps: GitProgressStep[];
  /** Files whose uncommitted changes moved to the worktree (`carried: <path>` lines). */
  carried: string[];
  /** Files still changed in the project checkout (`left: <path>\t<reason>` lines). */
  left: { path: string; reason: string }[];
  /** The result's text, shown when the move failed. */
  text: string;
}

const STEP_LINE = /^step: (pending|running|completed|failed) (.+)$/gm;
const CARRIED_LINE = /^carried: (.+)$/gm;
const LEFT_LINE = /^left: ([^\t\n]+)\t(.+)$/gm;

/** The text parts of a tool result (or the raw output when it is not an MCP envelope). */
function resultText(output: string) {
  const result = parseMcpResult(output);
  if (!result) return { text: output, isError: false };
  const text = result.parts.map((part) => (part.kind === 'text' ? part.text : '')).join('\n');
  return { text, isError: result.isError ?? false };
}

/** The `<key>: <value>` line of a result, or null. */
function factLine(text: string, key: string): string | null {
  const value = new RegExp(`^${key}: (.+)$`, 'm').exec(text)?.[1]?.trim();
  return value || null;
}

/** The setup steps a result lists (`step: <status> <label>` lines), in order. */
function stepLines(text: string): GitProgressStep[] {
  return [...text.matchAll(STEP_LINE)].map((match, index): GitProgressStep => ({
    id: `${index}`,
    // SAFETY: STEP_LINE only matches the four GitProgressStep statuses.
    status: match[1] as StepStatus,
    label: match[2].trim(),
  }));
}

/** What the tool answered: the `branch:` / `worktree:` / `step:` lines of a move that worked. */
function readWorktreeMoveResult(output: string | undefined): WorktreeMoveResult | null {
  if (!output) return null;
  const { text, isError } = resultText(output);
  const branch = factLine(text, 'branch');
  const worktreePath = factLine(text, 'worktree');
  const ok = !isError && branch !== null && worktreePath !== null;
  const carried = [...text.matchAll(CARRIED_LINE)].map((match) => match[1].trim());
  const left = [...text.matchAll(LEFT_LINE)].map((match) => ({
    path: match[1].trim(),
    reason: match[2].trim(),
  }));
  return { ok, branch, worktreePath, steps: stepLines(text), carried, left, text };
}

type StepIconSize = 'icon-xs' | 'icon-sm';
const STEP_SPINNER_SIZE = { 'icon-xs': 'xs', 'icon-sm': 'sm' } as const;

function StepIcon({ status, size = 'icon-sm' }: { status: StepStatus; size?: StepIconSize }) {
  if (status === 'completed') return <Check className={cn(size, 'text-status-success')} />;
  if (status === 'running') return <Spinner size={STEP_SPINNER_SIZE[size]} tone="primary" />;
  if (status === 'failed') return <X className={cn(size, 'text-destructive')} />;
  return (
    <span
      className={cn(size, 'border-muted-foreground/40 inline-block rounded-full border')}
      aria-hidden
    />
  );
}

function SetupSteps({ steps }: { steps: GitProgressStep[] }) {
  if (steps.length === 0) return null;
  return (
    <ol className="mt-1 space-y-0.5" data-testid="worktree-move-steps">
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
                step.status === 'failed' && 'text-destructive',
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

/** The files whose changes moved with the thread, and the ones that stayed behind. */
function CarriedChanges({ result }: { result: WorktreeMoveResult }) {
  const { t } = useTranslation();
  if (result.carried.length === 0 && result.left.length === 0) return null;
  return (
    <div className="mt-1 space-y-1" data-testid="worktree-move-changes">
      {result.carried.length > 0 && (
        <div data-testid="worktree-move-carried">
          <p className="text-muted-foreground text-xs">
            {t('tools.worktreeMove.carried', 'Uncommitted changes moved with the thread:')}
          </p>
          <ul className="space-y-0.5">
            {result.carried.map((file) => (
              <li key={file} className="flex min-w-0 items-center gap-1.5">
                <Check className="icon-xs text-status-success shrink-0" />
                <WithTooltip label={file} variant="mono">
                  <span className="text-compact truncate font-mono">{file}</span>
                </WithTooltip>
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.left.length > 0 && (
        <div data-testid="worktree-move-left">
          <p className="text-muted-foreground text-xs">
            {t('tools.worktreeMove.left', 'Still changed in the project checkout:')}
          </p>
          <ul className="space-y-0.5">
            {result.left.map((file) => (
              <li key={file.path} className="min-w-0">
                <WithTooltip label={file.path} variant="mono">
                  <span className="text-compact block truncate font-mono">{file.path}</span>
                </WithTooltip>
                <span className="text-muted-foreground text-2xs block wrap-break-word">
                  {file.reason}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** One of the two things the tool does: its state, its title and what it produced. */
function Milestone({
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

interface MilestoneStates {
  create: StepStatus;
  move: StepStatus;
}

/** Where each milestone stands, from the result (once it returned) or the live steps. */
function milestoneStates(result: WorktreeMoveResult | null, live: GitProgressStep[]) {
  if (result?.ok) return { create: 'completed', move: 'completed' } satisfies MilestoneStates;
  if (result) return { create: 'failed', move: 'pending' } satisfies MilestoneStates;
  if (live.some((step) => step.status === 'failed')) {
    return { create: 'failed', move: 'pending' } satisfies MilestoneStates;
  }
  return { create: 'running', move: 'pending' } satisfies MilestoneStates;
}

function cardTitle(t: (key: string, fallback: string) => string, states: MilestoneStates) {
  if (states.move === 'completed')
    return t('tools.worktreeMove.moved', 'Thread moved to a worktree');
  if (states.create === 'failed') {
    return t('tools.worktreeMove.failed', 'Could not move the thread to a worktree');
  }
  return t('tools.worktreeMove.moving', 'Moving the thread to a worktree');
}

/** A `funny_move_to_worktree` call: the worktree it creates, then the thread moving to it. */
export function WorktreeMoveCard({
  output,
  displayTime,
}: {
  output?: string;
  displayTime: string | null;
}) {
  const { t } = useTranslation();
  const threadId = useThreadId();
  const live = useThreadStore((s) =>
    threadId ? (s.setupProgressByThread[threadId] ?? NO_STEPS) : NO_STEPS,
  );
  const result = readWorktreeMoveResult(output);
  const states = milestoneStates(result, live);
  const failed = states.create === 'failed';
  // The live steps are fresher than the result's: the setup goes on after it.
  const steps = live.length > 0 || !result ? live : result.steps;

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
          {cardTitle(t, states)}
        </span>
        {displayTime && (
          <span className="text-muted-foreground text-2xs shrink-0 tabular-nums">
            {displayTime}
          </span>
        )}
      </div>
      <ol className="border-border/40 space-y-2 border-t px-3 py-2">
        <Milestone
          status={states.create}
          title={
            states.create === 'completed'
              ? t('tools.worktreeMove.created', 'Worktree created')
              : t('tools.worktreeMove.creating', 'Create the worktree')
          }
          testId="worktree-move-create"
        >
          {result?.ok && (
            <WithTooltip label={result.worktreePath} variant="mono">
              <span
                className="text-muted-foreground block truncate font-mono text-xs"
                data-testid="worktree-move-path"
              >
                {result.worktreePath}
              </span>
            </WithTooltip>
          )}
          <SetupSteps steps={steps} />
          {result && !result.ok && (
            <p
              className="text-destructive mt-1 text-xs whitespace-pre-wrap"
              data-testid="worktree-move-error"
            >
              {result.text}
            </p>
          )}
        </Milestone>
        <Milestone
          status={states.move}
          title={
            states.move === 'completed'
              ? t('tools.worktreeMove.movedTo', 'Thread moved to the worktree')
              : t('tools.worktreeMove.moveTo', 'Move the thread to the worktree')
          }
          testId="worktree-move-switch"
        >
          {result?.ok && (
            <div className="mt-0.5 space-y-1">
              <BranchBadge branch={result.branch!} size="xs" />
              <CarriedChanges result={result} />
              <p className="text-muted-foreground text-xs">
                {t('tools.worktreeMove.resumes', 'The agent continues in the worktree.')}
              </p>
            </div>
          )}
        </Milestone>
      </ol>
    </div>
  );
}
