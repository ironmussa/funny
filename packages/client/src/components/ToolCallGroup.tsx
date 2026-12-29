import type { JsonObject } from '@funny/shared/json';
import { useMemo, useState, memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { usePendingToolCalls } from '@/components/thread/pending-tool-calls-context';
import { Spinner } from '@/components/ui/spinner';
import { WithTooltip } from '@/components/ui/tooltip';
import type { TooltipCodeProps } from '@/components/ui/tooltip-code';
import { isAgentToolName } from '@/lib/render-items';
import { cn } from '@/lib/utils';

import { bashDescription } from './tool-cards/call-details';
import { getCallHeaderCode } from './tool-cards/header-code';
import { ToolCardChevron } from './tool-cards/ToolCardChevron';
import {
  TOOL_CARD_HEADER,
  TOOL_CARD_TONE,
  ToolCardSummary,
  ToolCardTime,
  ToolCardTitle,
} from './tool-cards/ToolCardHeaderParts';
import { useToolCallTime, useToolGroupTotalTime } from './tool-cards/use-tool-call-time';
import {
  formatInput,
  getFilePath,
  getToolLabel,
  isTodoToolName,
  useCallHeaderSummary,
} from './tool-cards/utils';

export interface ToolCallItem {
  id: string;
  name: string;
  input: string | JsonObject;
  output?: string;
  /** A truncated output's tail, flag and whole length (`@funny/shared/tool-output`). */
  outputTail?: string;
  outputTruncated?: boolean;
  outputLength?: number;
  author?: string;
  /** ISO timestamp of when this tool call was executed */
  timestamp?: string;
}

export interface ToolCallGroupProps {
  name: string;
  calls: ToolCallItem[];
  timestamp?: string;
  /**
   * Renderer for individual tool calls inside the expanded group. Injected by
   * the parent so this component doesn't import `ToolCallCard` directly —
   * that would form a static import cycle.
   */
  renderCall?: (call: ToolCallItem & { childToolCalls?: any[] }) => ReactNode;
}

function toolCallGroupAreEqual(prev: ToolCallGroupProps, next: ToolCallGroupProps) {
  if (
    prev.name !== next.name ||
    prev.renderCall !== next.renderCall ||
    prev.timestamp !== next.timestamp
  )
    return false;
  if (prev.calls === next.calls) return true;
  if (prev.calls.length !== next.calls.length) return false;
  for (let i = 0; i < prev.calls.length; i++) {
    if (prev.calls[i] !== next.calls[i]) return false;
  }
  return true;
}

/**
 * The group header's times, and whether one of its calls is running. While a
 * call runs, the collapsed header times that call; otherwise it dates the
 * group. Open, the header shows the group's total time; the running row times
 * itself.
 */
function useToolCallGroupTimes(calls: ToolCallItem[], timestamp: string | undefined) {
  const pending = usePendingToolCalls();
  const runningCall = calls.findLast((call) => pending.has(call.id));
  const collapsedTime = useToolCallTime(
    runningCall?.timestamp ?? timestamp,
    runningCall?.timestamp !== undefined,
  );
  const totalTime = useToolGroupTotalTime(
    calls[0]?.timestamp ?? timestamp,
    calls.at(-1)?.timestamp,
    runningCall !== undefined,
  );
  return { running: runningCall !== undefined, collapsedTime, totalTime };
}

/** A shell group (commands the user ran) opens expanded. */
function opensExpanded(name: string, calls: ToolCallItem[]) {
  return name === 'Bash' && calls.some((call) => call.author === 'shell');
}

export const ToolCallGroup = memo(function ToolCallGroup({
  name,
  calls,
  timestamp,
  renderCall,
}: ToolCallGroupProps) {
  const { t } = useTranslation();
  const { running, collapsedTime, totalTime } = useToolCallGroupTimes(calls, timestamp);
  const [expanded, setExpanded] = useState(() => opensExpanded(name, calls));
  const displayTime = expanded ? totalTime : collapsedTime;
  const isTodo = isTodoToolName(name);
  const label = getToolLabel(isTodo ? 'TodoWrite' : name, t);
  // Collapsed, the header shows what the latest call is doing (the command it
  // runs, the file it reads, …) while one runs, like a single card does.
  const lastCall = calls.at(-1);
  const lastSummary = useCallHeaderSummary(lastCall, t);
  const lastPath = useMemo(
    () => (lastCall ? getFilePath(lastCall.name, formatInput(lastCall.input)) : null),
    [lastCall],
  );
  const lastCode = useMemo(() => getCallHeaderCode(lastCall), [lastCall]);
  // A command goes by the agent's description of it, as in its own card.
  const lastDescription = useMemo(
    () => (lastCall?.name === 'Bash' ? bashDescription(formatInput(lastCall.input)) : null),
    [lastCall],
  );

  return (
    <ToolGroupFrame
      label={label}
      count={calls.length}
      summary={lastDescription ?? lastSummary}
      summaryCode={lastDescription ? null : lastCode}
      // A description (a subagent's, a command's) is prose, not a command or a path.
      summaryMono={!lastDescription && !isAgentToolName(name)}
      summaryFullText={lastPath}
      displayTime={displayTime}
      timeTooltip={expanded ? t('tools.groupTotalTime') : undefined}
      running={running}
      expanded={expanded}
      onToggle={() => setExpanded(!expanded)}
    >
      {renderCall ? calls.map((tc) => renderCall(tc)) : null}
    </ToolGroupFrame>
  );
}, toolCallGroupAreEqual);

/**
 * The frame of a group of calls of one tool: the tool's label, how many, and
 * (collapsed) its time and, while one runs, what the latest is doing and a
 * spinner; open, the calls' own cards. The stream's groups and the running
 * commands pinned above the composer share it, so both read the same.
 */
export function ToolGroupFrame({
  label,
  count,
  summary,
  summaryCode,
  summaryMono = true,
  summaryFullText,
  displayTime,
  timeTooltip,
  running,
  expanded,
  onToggle,
  children,
  testId,
}: {
  label: string;
  count: number;
  summary?: string | null;
  /** The code `summary` stands for, shown highlighted in its tooltip. */
  summaryCode?: TooltipCodeProps | null;
  /** False when `summary` is a description, not a command or a path. */
  summaryMono?: boolean;
  /** The whole path `summary` shortens, shown in its tooltip. */
  summaryFullText?: string | null;
  displayTime?: ReactNode;
  timeTooltip?: string;
  running: boolean;
  expanded: boolean;
  onToggle: () => void;
  children?: ReactNode;
  testId?: string;
}) {
  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
      data-testid={testId}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        data-testid={testId ? `${testId}-toggle` : undefined}
        className={cn(
          TOOL_CARD_HEADER,
          'w-full overflow-hidden rounded-md px-3 py-1 text-left text-sm phone:min-h-touch',
        )}
      >
        <div className="flex items-center gap-2">
          <ToolCardTitle>{label}</ToolCardTitle>
          <span
            className={cn(
              'bg-muted-foreground/15 inline-flex items-center justify-center rounded-full px-1.5 text-xs leading-4 font-medium',
              TOOL_CARD_TONE,
            )}
          >
            ×{count}
          </span>
          <ToolCardChevron expanded={expanded} />
          {running && !expanded && summary && (
            <ToolCardSummary
              text={summary}
              mono={summaryMono}
              tooltipCode={summaryCode}
              fullText={summaryFullText}
              data-testid="tool-call-group-last-summary"
              className="flex-1"
            />
          )}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {displayTime && (
              <WithTooltip label={timeTooltip}>
                <ToolCardTime running={running} data-testid="tool-call-group-time">
                  {displayTime}
                </ToolCardTime>
              </WithTooltip>
            )}
            {running && <Spinner data-testid="tool-call-group-running" size="sm" tone="muted" />}
          </span>
        </div>
      </button>
      {expanded && children != null && (
        <div className="border-border/40 space-y-0.5 border-t px-2 pt-1 pb-1">{children}</div>
      )}
    </div>
  );
}
