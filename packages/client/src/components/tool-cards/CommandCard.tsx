import type { JsonObject } from '@funny/shared/json';
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { WithTooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

import { showsCallSummary } from './call-summary';
import { CheckSummaryBody } from './check-cards';
import { isCheckSummary } from './check-result';
import { CommandOutput } from './CommandOutput';
import { jobOutput } from './job-output';
import { ToolContentArea } from './MobileContentPreview';
import { ToolCardChevron } from './ToolCardChevron';
import {
  TOOL_CARD_HEADER_END,
  ToolCardSummary,
  ToolCardTime,
  ToolCardTitle,
  toolCardHeader,
} from './ToolCardHeaderParts';

const JOB_STATUSES = new Set(['running', 'exited', 'failed', 'killed', 'cancelled', 'orphaned']);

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

/** How a command ended. One that exited with an error failed, whatever its exit code. */
function JobStatusBadge({ status, exitCode }: { status: string; exitCode: number | null }) {
  const { t } = useTranslation();
  const failed =
    status === 'failed' || (status === 'exited' && exitCode !== null && exitCode !== 0);
  const shown = failed ? 'failed' : status;
  return (
    <Badge
      variant={failed ? 'failed' : 'secondary'}
      size="xs"
      weight="normal"
      data-testid="command-card-status"
    >
      {JOB_STATUSES.has(shown) ? t(`tools.jobStatus.${shown}`) : shown}
    </Badge>
  );
}

/**
 * A command's report or end (the `Command` tool call the runtime adds, named
 * `Background` in older threads): its label and how it ended in the header, and the
 * command highlighted with its output when expanded; a check job shows the
 * command it ran and its result widget instead.
 */
export function CommandCard({
  parsed,
  output,
  running = false,
  hideLabel,
  displayTime,
  actions,
  onExpandedChange,
  testId = 'command-card',
}: {
  parsed: JsonObject;
  output?: string;
  /** The call is still in progress (`pendingToolCallIds`). */
  running?: boolean;
  hideLabel?: boolean;
  /** Right of the header: the call's time, or a live elapsed time. */
  displayTime?: ReactNode;
  /** Buttons right of the header, outside the toggle. */
  actions?: ReactNode;
  /** Told when the user opens or closes the card, to load what only the open card shows. */
  onExpandedChange?: (expanded: boolean) => void;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const toggle = () => {
    setOpen(!expanded);
    onExpandedChange?.(!expanded);
  };
  const { command, cwd, summary, status, exitCode } = jobFields(parsed);
  // The call itself is pending, or it launched a job that still runs.
  const inProgress = status ? status === 'running' : running;
  const shownOutput = useMemo(() => jobOutput(output), [output]);
  // A background `funny_run_checks` job prints only its summary: show it as the
  // check card does (its real command and widget), not the `run-cli` wrapper.
  const checkSummary = shownOutput && isCheckSummary(shownOutput) ? shownOutput : null;
  const canExpand = !!checkSummary || !!command;
  const expanded = open && canExpand;

  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
      data-testid={testId}
    >
      <div className="flex min-w-0 items-center">
        <CommandCardHeader
          canExpand={canExpand}
          expanded={expanded}
          onToggle={toggle}
          hideLabel={hideLabel}
          // A label is the agent's words and always shows; the command itself does not.
          summary={
            summary !== command || showsCallSummary({ running: inProgress, expanded, hideLabel })
              ? summary
              : null
          }
          command={command}
          status={status}
          exitCode={exitCode}
          displayTime={displayTime}
          spinning={inProgress}
        />
        {actions && <div className="flex shrink-0 items-center gap-1 pr-2">{actions}</div>}
      </div>
      {expanded && (
        <CommandCardBody
          checkSummary={checkSummary}
          command={command}
          cwd={cwd}
          output={shownOutput}
          running={inProgress}
        />
      )}
    </div>
  );
}

type JobFields = ReturnType<typeof jobFields>;

/** The toggle row: label, the command's summary, how it ended, its time. */
function CommandCardHeader({
  canExpand,
  expanded,
  onToggle,
  hideLabel,
  summary,
  command,
  status,
  exitCode,
  displayTime,
  spinning,
}: {
  canExpand: boolean;
  expanded: boolean;
  onToggle: () => void;
  hideLabel?: boolean;
  summary: JobFields['summary'];
  command: JobFields['command'];
  status: JobFields['status'];
  exitCode: JobFields['exitCode'];
  displayTime?: ReactNode;
  spinning: boolean;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      disabled={!canExpand}
      aria-expanded={canExpand ? expanded : undefined}
      onClick={onToggle}
      data-testid="command-card-toggle"
      className={cn(
        toolCardHeader(canExpand),
        'flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md px-3 py-1 text-left text-sm phone:min-h-touch',
      )}
    >
      {!hideLabel && <ToolCardTitle>{t('tools.command')}</ToolCardTitle>}
      {canExpand && <ToolCardChevron expanded={expanded} hideLabel={hideLabel} />}
      {summary && (
        <ToolCardSummary
          text={summary}
          // A description is prose; only the command itself is code.
          mono={command === summary}
          tooltipCode={command === summary ? { code: command, language: 'bash' } : null}
        />
      )}
      {/* A running job spins, like the other cards; a badge says how it ended. */}
      {status && status !== 'running' && <JobStatusBadge status={status} exitCode={exitCode} />}
      <span className={TOOL_CARD_HEADER_END}>
        {displayTime && <ToolCardTime running={spinning}>{displayTime}</ToolCardTime>}
        {spinning && <Spinner size="sm" tone="muted" data-testid="command-card-running" />}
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
