/**
 * The card for a `funny_run_checks` call (tests, type check, lint, format,
 * build). While it runs, the runner's `agent:check_run` announcement (matched
 * by `checkInputKey(input)`) names the progress file, so the widget follows it
 * live; once it returns, the result carries `progressPath`. If the file is
 * gone, the summary shows. A check the agent runs through Bash stays a plain
 * Bash card: only funny's own runs get the widget.
 */
import { checkInputKey } from '@funny/shared/checks';
import type { JsonObject } from '@funny/shared/json';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ProgressLoading } from '@/components/progress/progress-parts';
import { TaskProgressBlock } from '@/components/TaskProgressBlock';
import { TestProgressBlock } from '@/components/TestProgressBlock';
import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { WithTooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useCheckRun } from '@/stores/check-runs-store';
import { useThreadId } from '@/stores/thread-context';

import { readCheckResult } from './check-result';
import { HighlightedCode } from './HighlightedCode';
import { parseMcpResult } from './mcp-tool';
import { ToolCardChevron } from './ToolCardChevron';
import {
  TOOL_CARD_BODY,
  TOOL_CARD_HEADER,
  ToolCardTime,
  ToolCardTitle,
} from './ToolCardHeaderParts';

/** A part of an open check card, ruled off from what is above it. */
const CHECK_SECTION = cn(TOOL_CARD_BODY, 'border-border/40 not-first:border-t');

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** The text of a tool result (the MCP envelope's text parts, or the raw output). */
function resultText(output: string | undefined): string {
  if (!output) return '';
  const result = parseMcpResult(output);
  if (!result) return output;
  return result.parts.map((part) => (part.kind === 'text' ? part.text : '')).join('\n');
}

/** The files or packages the call asked to run, from its `scope` list. */
function requestedScope(parsed: { scope?: unknown }): string[] {
  return Array.isArray(parsed.scope)
    ? parsed.scope.filter((item): item is string => isString(item))
    : [];
}

/**
 * What the run covers: the command it ran once the result names it (it already
 * includes the scope and filter), else what the call asked for (a custom
 * command, or its scope and test-name filter) while it is still running.
 */
function CheckRunDetails({
  parsed,
  command,
  cwd,
}: {
  parsed: JsonObject;
  command: string | null;
  cwd: string | null;
}) {
  const { t } = useTranslation();
  const requested = isString(parsed.command) ? parsed.command : null;
  const scope = requestedScope(parsed);
  const filter = isString(parsed.filter) ? parsed.filter : null;
  const shown = command ?? requested;

  if (shown) {
    return (
      <div className={CHECK_SECTION}>
        <WithTooltip label={cwd ? t('checks.cwd', { cwd }) : undefined} variant="mono">
          <div
            className="border-border/40 bg-background/80 flex overflow-x-auto rounded border px-2.5 py-1.5 font-mono text-xs leading-relaxed"
            data-testid="check-run-command"
          >
            <span className="text-muted-foreground/60 shrink-0 whitespace-pre select-none">
              {'$ '}
            </span>
            <HighlightedCode code={shown} language="bash" className="min-w-0 flex-1" />
          </div>
        </WithTooltip>
      </div>
    );
  }
  if (scope.length === 0 && !filter) return null;
  return (
    <div
      className={cn(CHECK_SECTION, 'flex flex-wrap items-center gap-1 text-xs')}
      data-testid="check-run-scope"
    >
      {scope.map((item) => (
        <Badge
          key={item}
          variant="outline"
          size="xs"
          weight="normal"
          mono
          className="max-w-full"
          title={item}
        >
          {item}
        </Badge>
      ))}
      {filter && (
        <Badge variant="secondary" size="xs" weight="normal" mono>
          {t('checks.filter', { filter })}
        </Badge>
      )}
    </div>
  );
}

/** The toggle row: the check's name, how it ended when it did not pass, its time. */
function CheckHeader({
  label,
  problem,
  displayTime,
  running,
  expanded,
  onToggle,
}: {
  label: string;
  problem: 'failed' | 'cancelled' | null;
  displayTime: string | null;
  running: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      data-testid="check-run-toggle"
      className={cn(
        TOOL_CARD_HEADER,
        'flex w-full items-center gap-2 overflow-hidden rounded-md px-3 py-1 text-left text-sm phone:min-h-touch',
      )}
    >
      <ToolCardTitle className="min-w-0 shrink truncate">{label}</ToolCardTitle>
      <ToolCardChevron expanded={expanded} />
      {problem && (
        <Badge
          variant={problem === 'failed' ? 'failed' : 'secondary'}
          size="xs"
          weight="normal"
          data-testid="check-run-problem"
        >
          {t(`tools.jobStatus.${problem}`)}
        </Badge>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {displayTime && <ToolCardTime running={running}>{displayTime}</ToolCardTime>}
        {/* Open, the widget shows that it runs. */}
        {running && !expanded && <Spinner size="sm" tone="muted" data-testid="check-run-running" />}
      </span>
    </button>
  );
}

function SummaryText({ text, testId }: { text: string; testId: string }) {
  return (
    <pre
      data-testid={testId}
      className="text-muted-foreground overflow-x-auto font-mono text-xs whitespace-pre-wrap"
    >
      {text}
    </pre>
  );
}

/**
 * How much earlier than the call's own time a run may be announced and still be
 * its run: the call's time and the announcement are stamped by the same runner,
 * but at different steps.
 */
const ANNOUNCE_SKEW_MS = 1_000;

/**
 * Whether an announced run belongs to the call made at `timestamp`. Runs are
 * matched by input, so two calls of the same check share their announcements:
 * a run announced before the call was made is an earlier call's run.
 */
function isRunOfCall(startedAt: number, timestamp: string | undefined): boolean {
  const madeAt = timestamp ? Date.parse(timestamp) : Number.NaN;
  return Number.isNaN(madeAt) || startedAt >= madeAt - ANNOUNCE_SKEW_MS;
}

/** Where a call's progress is: its result once it returned, else the runner's announcement. */
function useCheckRunSource(
  parsed: JsonObject,
  output: string | undefined,
  timestamp: string | undefined,
) {
  const threadId = useThreadId();
  const inputKey = useMemo(() => checkInputKey(parsed), [parsed]);
  const latest = useCheckRun(threadId, inputKey);
  const announced = latest && isRunOfCall(latest.startedAt, timestamp) ? latest : undefined;
  const text = useMemo(() => resultText(output), [output]);
  const result = useMemo(() => readCheckResult(text), [text]);
  return {
    text,
    /** The call returned a run's result, not a message saying it could not run. */
    finished: result.path !== null,
    problem: result.problem,
    command: result.command,
    cwd: result.cwd,
    ...runLocation(result, announced, parsed),
  };
}

/** The run's progress file and kind: from its result, else its announcement, else the request. */
function runLocation(
  result: { path?: string | null; kind?: string | null },
  announced: { path?: string | null; kind?: string | null } | undefined,
  parsed: JsonObject,
) {
  const requested = isString(parsed.kind) ? parsed.kind : 'test';
  return {
    path: result.path ?? announced?.path ?? null,
    kind: result.kind ?? announced?.kind ?? requested,
  };
}

/**
 * The widget for the run, its summary when the file is gone, "starting", or
 * "interrupted" for a call that stopped without a run or a result (its session
 * ended while it ran).
 */
function CheckRunBody({
  path,
  kind,
  text,
  interrupted = false,
}: {
  path: string | null;
  kind: string;
  text: string;
  interrupted?: boolean;
}) {
  const { t } = useTranslation();
  const summary = text ? <SummaryText text={text} testId="check-run-summary" /> : null;
  if (path && kind === 'test') return <TestProgressBlock path={path} fallback={summary} />;
  if (path) return <TaskProgressBlock path={path} fallback={summary} />;
  if (summary) return summary;
  if (interrupted) {
    return (
      <p className="text-muted-foreground text-xs" data-testid="check-run-interrupted">
        {t('checks.interrupted')}
      </p>
    );
  }
  return <ProgressLoading label={t('checks.starting')} testId="check-run-starting" />;
}

const NO_REQUEST: JsonObject = {};

/**
 * A finished check from its summary alone (a background check job's output):
 * the command it ran and its widget, or the summary when the file is gone.
 */
export function CheckSummaryBody({ text }: { text: string }) {
  const result = useMemo(() => readCheckResult(text), [text]);
  return (
    <div data-testid="check-summary-body">
      <CheckRunDetails parsed={NO_REQUEST} command={result.command} cwd={result.cwd} />
      <div className={CHECK_SECTION}>
        <CheckRunBody path={result.path} kind={result.kind ?? 'test'} text={text} />
      </div>
    </div>
  );
}

/**
 * A `funny_run_checks` call. Open while it runs, to follow its live widget, and
 * one line once it has a result, like the other tool cards; the user's own
 * choice stays. A call with no run to show (it could not start, or was
 * interrupted) stays open: its body is the one line that says why.
 */
export function CheckRunCard({
  parsed,
  output,
  running = false,
  timestamp,
  displayTime,
}: {
  parsed: JsonObject;
  output?: string;
  /** The call is still in progress. */
  running?: boolean;
  /** ISO time the call was made: an earlier call of the same check is not this one. */
  timestamp?: string;
  displayTime: string | null;
}) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<boolean | null>(null);
  const { path, kind, text, command, cwd, finished, problem } = useCheckRunSource(
    parsed,
    output,
    timestamp,
  );
  const expanded = chosen ?? !finished;

  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
      data-testid="check-run-card"
    >
      <CheckHeader
        label={t('checks.run', { kind: kind.charAt(0).toUpperCase() + kind.slice(1) })}
        problem={problem}
        displayTime={displayTime}
        running={running}
        expanded={expanded}
        onToggle={() => setChosen(!expanded)}
      />
      {expanded && (
        <>
          <CheckRunDetails parsed={parsed} command={command} cwd={cwd} />
          <div className={CHECK_SECTION}>
            <CheckRunBody path={path} kind={kind} text={text} interrupted={!running && !output} />
          </div>
        </>
      )}
    </div>
  );
}
