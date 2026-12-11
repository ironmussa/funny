import type { TaskIssue, TaskProgress, TaskStep } from '@funny/shared/task-progress';
import { AlertTriangle, X } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  formatDuration,
  ProgressFileFallback,
  runElapsed,
  BAR_TONE,
  StatusIcon,
  TONE,
  useNow,
  type TFunction,
} from '@/components/progress/progress-parts';
import { Progress } from '@/components/ui/progress';
import { WithTooltip } from '@/components/ui/tooltip';
import { useNearViewport } from '@/hooks/use-near-viewport';
import { useTaskProgress } from '@/hooks/use-task-progress';
import { createAnsiConverter, stripAnsi } from '@/lib/ansi-to-html';
import { summarizeTaskProgress } from '@/lib/task-progress-summary';
import { cn } from '@/lib/utils';

/** Issues listed before the rest collapse into "showing the first N". */
const ISSUES_SHOWN = 15;

function IssueCounts({ errors, warnings }: { errors: number; warnings: number }) {
  return (
    <>
      {errors > 0 && <span className={TONE.failed}>✗ {errors}</span>}
      {warnings > 0 && <span className={TONE.skipped}>⚠ {warnings}</span>}
    </>
  );
}

function stepElapsed(step: TaskStep, now: number): number | undefined {
  if (step.durationMs !== undefined) return step.durationMs;
  return step.startedAt !== undefined ? now - step.startedAt : undefined;
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

/** What the tool said it checked (files, lines, rules), and "no issues" once it passed clean, beside the step name. */
function StepStats({ step, t }: { step: TaskStep; t: TFunction }) {
  const parts = [
    step.files !== undefined && t('taskProgress.files', { count: step.files }),
    step.lines !== undefined &&
      t('taskProgress.lines', { count: step.lines, formatted: compact.format(step.lines) }),
    step.rules !== undefined && t('taskProgress.rules', { count: step.rules }),
  ].filter((part): part is string => Boolean(part));
  const clean = step.status === 'passed' && step.errors === 0 && step.warnings === 0;
  if (!parts.length && !clean) return null;
  return (
    <span
      className="text-muted-foreground flex min-w-0 gap-x-2 overflow-hidden whitespace-nowrap tabular-nums"
      data-testid={`task-progress-stats-${step.name}`}
    >
      {parts.map((part) => (
        <span key={part}>{part}</span>
      ))}
      {clean && <span className={TONE.passed}>{t('taskProgress.noIssues')}</span>}
    </span>
  );
}

/** Tools write colored output (vitest, tsc): the tail keeps its ANSI colors instead of showing raw escapes. */
const tailConverter = createAnsiConverter({
  fg: 'hsl(var(--muted-foreground))',
  bg: 'transparent',
  newline: false,
});

/** The output tail of a failed step, ANSI colors rendered (the converter escapes HTML). */
function StepTail({ step, t }: { step: TaskStep; t: TFunction }) {
  const html = useMemo(() => tailConverter.toHtml(step.tail.join('\n')), [step.tail]);
  return (
    <pre
      className="bg-muted/40 text-muted-foreground ml-5 overflow-x-auto rounded px-2 py-1 font-mono whitespace-pre-wrap"
      data-testid={`task-progress-tail-${step.name}`}
      aria-label={t('taskProgress.output')}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/** What a running step prints now, or the output tail of a failed one. */
function StepDetail({ step, t }: { step: TaskStep; t: TFunction }) {
  if (step.status === 'running' && step.current) {
    const current = stripAnsi(step.current);
    return (
      <WithTooltip label={current} variant="mono">
        <span className="text-muted-foreground truncate pl-5 font-mono">{current}</span>
      </WithTooltip>
    );
  }
  // The tail is for a step that failed without reporting issues; reported ones show in the issue list.
  const reportedIssues = step.errors + step.warnings > 0;
  if (step.status === 'failed' && step.tail.length > 0 && !reportedIssues) {
    return <StepTail step={step} t={t} />;
  }
  return null;
}

function StepRow({ step, now, t }: { step: TaskStep; now: number; t: TFunction }) {
  const elapsed = stepElapsed(step, now);
  const showUnits = step.unitsTotal !== undefined && step.status === 'running';
  return (
    <li
      data-testid={`task-progress-step-${step.name}`}
      data-status={step.status}
      className="flex min-w-0 flex-col gap-0.5 py-1"
    >
      <div className="flex min-w-0 items-center gap-2">
        <StatusIcon status={step.status} />
        <WithTooltip label={step.id} variant="mono">
          <span className="truncate font-medium">{step.name}</span>
        </WithTooltip>
        <StepStats step={step} t={t} />
        <span className="text-muted-foreground ml-auto flex shrink-0 items-center gap-2 tabular-nums">
          {showUnits && (
            <span data-testid={`task-progress-units-${step.name}`}>
              {t('taskProgress.units', { done: step.unitsDone ?? 0, total: step.unitsTotal })}
            </span>
          )}
          <IssueCounts errors={step.errors} warnings={step.warnings} />
          {elapsed !== undefined && <span>{formatDuration(elapsed, t)}</span>}
        </span>
      </div>
      <StepDetail step={step} t={t} />
    </li>
  );
}

function issueLocation(issue: TaskIssue): string | undefined {
  if (!issue.file) return undefined;
  return issue.line
    ? `${issue.file}:${issue.line}${issue.column ? `:${issue.column}` : ''}`
    : issue.file;
}

function IssueList({ issues, total, t }: { issues: TaskIssue[]; total: number; t: TFunction }) {
  const shown = issues.slice(0, ISSUES_SHOWN);
  return (
    <div className="flex flex-col gap-1" data-testid="task-progress-issues">
      <span className="text-muted-foreground font-medium">{t('taskProgress.issues')}</span>
      <ul className="flex flex-col gap-0.5">
        {shown.map((issue, index) => {
          const SeverityIcon = issue.severity === 'error' ? X : AlertTriangle;
          const location = issueLocation(issue);
          return (
            <li key={index} className="flex min-w-0 items-start gap-2">
              <SeverityIcon
                className={cn(
                  'mt-0.5 size-3.5 shrink-0',
                  issue.severity === 'error' ? 'text-status-error' : 'text-status-warning',
                )}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                {location && <span className="font-mono">{location} </span>}
                <span className="text-muted-foreground">{issue.message}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {total > shown.length && (
        <span className="text-muted-foreground">
          {t('taskProgress.moreIssues', { shown: shown.length, total })}
        </span>
      )}
    </div>
  );
}

function TaskProgressView({ progress }: { progress: TaskProgress }) {
  const { t } = useTranslation();
  const running = progress.status === 'running';
  const now = useNow(running);
  const summary = summarizeTaskProgress(progress);

  return (
    <div
      data-testid="task-progress"
      data-status={progress.status}
      className="bg-card text-card-foreground flex flex-col gap-2 rounded-md border p-3 text-xs"
    >
      <div className="flex items-center gap-2">
        <StatusIcon status={progress.status} />
        <span className="font-medium">
          {t(`taskProgress.status.${progress.status}`, { title: progress.title })}
        </span>
        {running && progress.concurrency && (
          <span className="text-muted-foreground tabular-nums" data-testid="task-progress-running">
            {t('taskProgress.running', {
              count: summary.stepsRunning,
              max: progress.concurrency,
            })}
          </span>
        )}
        <span
          className="text-muted-foreground ml-auto tabular-nums"
          data-testid="task-progress-elapsed"
        >
          {formatDuration(runElapsed(progress, now), t)}
        </span>
      </div>

      <Progress
        value={summary.percent}
        tone={BAR_TONE[progress.status]}
        className="h-1.5"
        data-testid="task-progress-bar"
      />

      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
        <span data-testid="task-progress-steps">
          {t('taskProgress.steps', { done: summary.stepsDone, total: progress.steps.length })}
        </span>
        <span>{Math.floor(summary.percent)}%</span>
        {summary.errors > 0 && (
          <span className={TONE.failed} data-testid="task-progress-errors">
            {t('taskProgress.errors', { count: summary.errors })}
          </span>
        )}
        {summary.warnings > 0 && (
          <span className={TONE.skipped} data-testid="task-progress-warnings">
            {t('taskProgress.warnings', { count: summary.warnings })}
          </span>
        )}
      </div>

      <ul className="divide-border/60 divide-y">
        {progress.steps.map((step) => (
          <StepRow key={step.id} step={step} now={now} t={t} />
        ))}
      </ul>

      {progress.issues.length > 0 && (
        <IssueList issues={progress.issues} total={summary.errors + summary.warnings} t={t} />
      )}
    </div>
  );
}

/** Follows the task progress file at `path` and renders it. */
export function TaskProgressBlock({
  path,
  fallback,
}: {
  path: string | null;
  /** Shown instead of the error when the file cannot be read (e.g. it was cleaned up). */
  fallback?: ReactNode;
}) {
  // Read once the card is near the visible area: a transcript mounts them all.
  const [ref, near] = useNearViewport<HTMLDivElement>();
  const state = useTaskProgress(path, near);
  if (state.kind === 'ready') return <TaskProgressView progress={state.progress} />;
  if (state.kind === 'error' && fallback) return fallback;
  return (
    <div ref={ref}>
      <ProgressFileFallback
        kind={state.kind}
        path={path}
        testIdPrefix="task-progress"
        reading={near}
      />
    </div>
  );
}
