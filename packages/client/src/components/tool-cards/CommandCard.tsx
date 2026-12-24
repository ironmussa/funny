import type { JsonObject } from '@funny/shared/json';
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { WithTooltip } from '@/components/ui/tooltip';
import { TruncatedText } from '@/components/ui/truncated-text';

import { showsCallSummary } from './call-summary';
import { CheckSummaryBody } from './check-cards';
import { isCheckSummary } from './check-result';
import { CommandOutput } from './CommandOutput';
import { jobOutput } from './job-output';
import { ToolContentArea } from './MobileContentPreview';
import { ToolCardChevron } from './ToolCardChevron';

const JOB_STATUSES = new Set(['running', 'exited', 'failed', 'killed', 'cancelled']);

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

/** The job fields a `Command` tool call reports; any of them may be missing. */
interface CommandJobInput {
  command?: unknown;
  cwd?: unknown;
  label?: unknown;
  status?: unknown;
  exitCode?: unknown;
}

/** A non-blank string. */
function isText(value: unknown): value is string {
  return isString(value) && value.trim() !== '';
}

/** The job fields the card shows, each null when the call did not report it. */
function jobFields(parsed: CommandJobInput) {
  const command = isText(parsed.command) ? parsed.command : null;
  return {
    command,
    cwd: isText(parsed.cwd) ? parsed.cwd : null,
    summary: (isText(parsed.label) ? parsed.label : null) ?? command,
    status: isText(parsed.status) ? parsed.status : null,
    exitCode: isNumber(parsed.exitCode) ? parsed.exitCode : null,
  };
}

function JobStatusBadge({ status, exitCode }: { status: string; exitCode: number | null }) {
  const { t } = useTranslation();
  const failed = status === 'failed' || (exitCode !== null && exitCode !== 0);
  return (
    <Badge
      variant={failed ? 'destructive' : 'secondary'}
      size="xs"
      weight="normal"
      data-testid="command-card-status"
    >
      {JOB_STATUSES.has(status) ? t(`tools.jobStatus.${status}`) : status}
      {exitCode !== null && ` · ${t('tools.commandExitCode')} ${exitCode}`}
    </Badge>
  );
}

/**
 * A command's report or end (the `Command` tool call the runtime adds, named
 * `Background` in older threads): its label, status and exit code in the header, and the
 * command highlighted with its output when expanded; a check job shows the
 * command it ran and its result widget instead.
 */
export function CommandCard({
  parsed,
  output,
  running = false,
  hideLabel,
  displayTime,
  preview,
  actions,
  testId = 'command-card',
}: {
  parsed: JsonObject;
  output?: string;
  /** The call is still in progress (`pendingToolCallIds`). */
  running?: boolean;
  hideLabel?: boolean;
  /** Right of the header: the call's time, or a live elapsed time. */
  displayTime?: ReactNode;
  /** One line under the header while collapsed (a running job's last output). */
  preview?: string | null;
  /** Buttons right of the header, outside the toggle. */
  actions?: ReactNode;
  testId?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const { command, cwd, summary, status, exitCode } = jobFields(parsed);
  const shownOutput = useMemo(() => jobOutput(output), [output]);
  // A background `funny_run_checks` job prints only its summary: show it as the
  // check card does (its real command and widget), not the `run-cli` wrapper.
  const checkSummary = shownOutput && isCheckSummary(shownOutput) ? shownOutput : null;

  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
      data-testid={testId}
    >
      <div className="flex min-w-0 items-center">
        <CommandCardHeader
          expanded={expanded}
          onToggle={() => setExpanded(!expanded)}
          hideLabel={hideLabel}
          summary={
            showsCallSummary({ running: running || status === 'running', expanded, hideLabel })
              ? summary
              : null
          }
          command={command}
          status={status}
          exitCode={exitCode}
          displayTime={displayTime}
        />
        {actions && <div className="flex shrink-0 items-center gap-1 pr-2">{actions}</div>}
      </div>
      {!expanded && preview && (
        <div className="px-3 pb-1.5 text-xs">
          <TruncatedText
            text={preview}
            render={<code />}
            className="block"
            data-testid={`${testId}-preview`}
          />
        </div>
      )}
      {expanded && (
        <CommandCardBody
          checkSummary={checkSummary}
          command={command}
          cwd={cwd}
          output={shownOutput}
          running={running}
        />
      )}
    </div>
  );
}

type JobFields = ReturnType<typeof jobFields>;

/** The toggle row: label, the command's summary, how it ended, its time. */
function CommandCardHeader({
  expanded,
  onToggle,
  hideLabel,
  summary,
  command,
  status,
  exitCode,
  displayTime,
}: {
  expanded: boolean;
  onToggle: () => void;
  hideLabel?: boolean;
  summary: JobFields['summary'];
  command: JobFields['command'];
  status: JobFields['status'];
  exitCode: JobFields['exitCode'];
  displayTime?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      data-testid="command-card-toggle"
      className="hover:bg-accent/30 flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md px-3 py-1.5 text-left text-sm"
    >
      {!hideLabel && (
        <span className="text-muted-foreground shrink-0 font-mono font-medium">
          {t('tools.command')}
        </span>
      )}
      <ToolCardChevron expanded={expanded} />
      {summary && (
        <TruncatedText
          text={summary}
          tooltipCode={command === summary ? { code: command, language: 'bash' } : null}
        />
      )}
      {/* A running job spins, like the other cards; a badge says how it ended. */}
      {status && status !== 'running' && <JobStatusBadge status={status} exitCode={exitCode} />}
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {displayTime && (
          <span className="text-muted-foreground text-2xs shrink-0 tabular-nums">
            {displayTime}
          </span>
        )}
        {status === 'running' && (
          <Spinner size="sm" tone="muted" data-testid="command-card-running" />
        )}
      </span>
    </button>
  );
}

/** The expanded body: a check job's result widget, else the command and its output. */
function CommandCardBody({
  checkSummary,
  command,
  cwd,
  output,
  running,
}: {
  checkSummary: string | null;
  command: JobFields['command'];
  cwd: JobFields['cwd'];
  output: string | undefined;
  running: boolean;
}) {
  if (checkSummary) {
    return (
      <ToolContentArea viewportProps={{ className: 'max-h-[50vh] scroll-fade-none' }}>
        <CheckSummaryBody text={checkSummary} />
      </ToolContentArea>
    );
  }
  if (!command) return null;
  return (
    <ToolContentArea viewportProps={{ className: 'max-h-[50vh] scroll-fade-none' }}>
      {cwd && (
        <WithTooltip label={cwd} variant="mono">
          <div className="text-muted-foreground truncate px-3 pt-2 font-mono text-xs">{cwd}</div>
        </WithTooltip>
      )}
      <CommandOutput command={command} output={output} running={running} />
    </ToolContentArea>
  );
}
