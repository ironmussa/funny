import type { JsonObject } from '@funny/shared/json';
import { ChevronRight, Wrench, ListTodo, Bot } from 'lucide-react';
import { useState, memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { usePendingToolCalls } from '@/components/thread/pending-tool-calls-context';
import { Spinner } from '@/components/ui/spinner';
import { WithTooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

import { useToolCallTime, useToolGroupTotalTime } from './tool-cards/use-tool-call-time';
import { getToolLabel, isTodoToolName, useCallHeaderSummary } from './tool-cards/utils';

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

/** The group's header icon, by the tool's kind. A component, not a lookup in
 * render: React Compiler refuses a component picked during render. */
function GroupIcon({ name }: { name: string }) {
  const className = 'icon-xs text-muted-foreground shrink-0';
  if (isTodoToolName(name)) return <ListTodo className={className} />;
  if (name === 'Task' || name === 'Agent') return <Bot className={className} />;
  return <Wrench className={className} />;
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
  // runs, the file it reads, …), like a single card would.
  const lastSummary = useCallHeaderSummary(calls.at(-1), t);

  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="hover:bg-accent/30 w-full overflow-hidden rounded-md px-3 py-1.5 text-left text-xs"
      >
        <div className="flex items-center gap-2">
          <ChevronRight
            className={cn('icon-xs shrink-0 text-muted-foreground', expanded && 'rotate-90')}
          />
          <GroupIcon name={name} />
          <span className="text-foreground shrink-0 font-mono font-medium">{label}</span>
          <span className="bg-muted-foreground/20 text-muted-foreground inline-flex items-center justify-center rounded-full px-1.5 text-xs leading-4 font-medium">
            ×{calls.length}
          </span>
          {!expanded && lastSummary && (
            <WithTooltip label={lastSummary} variant="mono">
              <span
                data-testid="tool-call-group-last-summary"
                className="text-muted-foreground min-w-0 flex-1 truncate font-mono"
              >
                {lastSummary}
              </span>
            </WithTooltip>
          )}
          {displayTime && (
            <WithTooltip label={expanded ? t('tools.groupTotalTime') : undefined}>
              <span
                data-testid="tool-call-group-time"
                className="text-muted-foreground text-2xs ml-auto shrink-0 tabular-nums"
              >
                {displayTime}
              </span>
            </WithTooltip>
          )}
          {running && <Spinner data-testid="tool-call-group-running" size="xs" tone="muted" />}
        </div>
      </button>
      {expanded && renderCall && (
        <div className="border-border/40 space-y-1.5 border-t px-2 pt-1 pb-2">
          {calls.map((tc) => renderCall(tc))}
        </div>
      )}
    </div>
  );
}, toolCallGroupAreEqual);
