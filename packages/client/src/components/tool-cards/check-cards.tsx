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
import { ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ProgressLoading } from '@/components/progress/progress-parts';
import { TaskProgressBlock } from '@/components/TaskProgressBlock';
import { TestProgressBlock } from '@/components/TestProgressBlock';
import { Badge } from '@/components/ui/badge';
import { WithTooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useCheckRun } from '@/stores/check-runs-store';
import { useThreadId } from '@/stores/thread-context';

import { readCheckResult } from './check-result';
import { HighlightedCode } from './HighlightedCode';
import { parseMcpResult } from './mcp-tool';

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
      <div className="px-3 pb-2">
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
      className="flex flex-wrap items-center gap-1 px-3 pb-1.5 text-xs"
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

function CheckHeader({
  label,
  displayTime,
  expanded,
  onToggle,
  testId,
}: {
  label: string;
  displayTime: string | null;
  expanded?: boolean;
  onToggle?: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      aria-expanded={onToggle ? expanded : undefined}
      onClick={onToggle}
      disabled={!onToggle}
      data-testid={testId}
      className="hover:bg-accent/30 flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-xs disabled:cursor-default disabled:hover:bg-transparent"
    >
      <span className="text-foreground min-w-0 truncate font-mono font-medium">{label}</span>
      {(displayTime || onToggle) && (
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {displayTime && (
            <span className="text-muted-foreground text-2xs shrink-0 tabular-nums">
              {displayTime}
            </span>
          )}
          {onToggle && (
            <ChevronRight
              className={cn('icon-xs shrink-0 text-muted-foreground', expanded && 'rotate-90')}
            />
          )}
        </span>
      )}
    </button>
  );
}

function SummaryText({ text, testId }: { text: string; testId: string }) {
  return (
    <pre
      data-testid={testId}
      className="text-muted-foreground overflow-x-auto px-3 py-2 font-mono text-xs whitespace-pre-wrap"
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
    <div className="pt-2" data-testid="check-summary-body">
      <CheckRunDetails parsed={NO_REQUEST} command={result.command} cwd={result.cwd} />
      <div className="border-border/40 border-t p-2">
        <CheckRunBody path={result.path} kind={result.kind ?? 'test'} text={text} />
      </div>
    </div>
  );
}

/** A `funny_run_checks` call: its live widget, then its result. */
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
  const [showSummary, setShowSummary] = useState(false);
  const { path, kind, text, command, cwd } = useCheckRunSource(parsed, output, timestamp);
  const canExpand = Boolean(path && text);

  return (
    <div
      className="border-border max-w-full overflow-hidden rounded-lg border text-sm"
      data-testid="check-run-card"
    >
      <CheckHeader
        label={t('checks.run', { kind })}
        displayTime={displayTime}
        expanded={showSummary}
        onToggle={canExpand ? () => setShowSummary(!showSummary) : undefined}
        testId="check-run-toggle"
      />
      <CheckRunDetails parsed={parsed} command={command} cwd={cwd} />
      <div className="border-border/40 border-t p-2">
        <CheckRunBody path={path} kind={kind} text={text} interrupted={!running && !output} />
      </div>
      {canExpand && showSummary && <SummaryText text={text} testId="check-run-result-text" />}
    </div>
  );
}
