import type { JsonObject } from '@funny/shared/json';
import { Suspense, lazy, useState, useMemo, memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/spinner';
import { TruncatedText } from '@/components/ui/truncated-text';
import {
  remarkPlugins,
  baseMarkdownComponents,
  markdownProseClassName,
} from '@/lib/markdown-components';
import { groupConsecutiveToolCalls, type ToolItem } from '@/lib/render-items';
import { cn } from '@/lib/utils';

import { showsCallSummary } from './call-summary';
import { ToolContentArea } from './MobileContentPreview';
import { ToolCardChevron } from './ToolCardChevron';
import { TruncatedOutputNotice } from './truncated-output';

const LazyMarkdown = lazy(() =>
  import('react-markdown').then(({ default: ReactMarkdown }) => ({
    default: function TaskMarkdown({ content }: { content: string }) {
      return (
        <ReactMarkdown remarkPlugins={remarkPlugins} components={baseMarkdownComponents}>
          {content}
        </ReactMarkdown>
      );
    },
  })),
);

/**
 * Normalize Task tool output: legacy data stored output as a JSON-stringified
 * array of content blocks (e.g. [{"type":"text","text":"..."}]).
 * Extract and join the text blocks into a plain string.
 */
function normalizeTaskOutput(output: string): string {
  if (!output.startsWith('[')) return output;
  try {
    const parsed = JSON.parse(output);
    if (Array.isArray(parsed) && parsed.length > 0 && parsed[0]?.type === 'text') {
      return parsed
        .flatMap((block: any) => (block.type === 'text' && block.text ? [block.text] : []))
        .join('\n\n');
    }
  } catch {
    /* not JSON, use as-is */
  }
  return output;
}

function TaskResult({ rawOutput }: { rawOutput?: string }) {
  const { t } = useTranslation();
  const { output, toolsUsed } = useMemo(() => {
    const normalized = rawOutput ? normalizeTaskOutput(rawOutput) : '';
    // Claude's subagent results can begin with harness metadata, not Markdown.
    // Only consume a complete leading header; preserve tags in the report itself.
    const header = normalized.match(
      /^\s*<tools-used-before-summary>([\s\S]*?)<\/tools-used-before-summary>/,
    );
    return {
      output: header ? normalized.slice(header[0].length).trimStart() : normalized,
      toolsUsed: header?.[1].trim(),
    };
  }, [rawOutput]);

  return (
    <>
      {toolsUsed && (
        <div className="px-3 py-2">
          <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 font-mono text-xs">
            {toolsUsed}
          </span>
        </div>
      )}

      {/* Final text output rendered as markdown */}
      {output && (
        <div className="px-3 py-2">
          <div className="text-muted-foreground mb-1 text-xs font-semibold uppercase">
            {t('tools.output')}
          </div>
          <div
            className={cn(
              markdownProseClassName,
              'border-border/40 bg-background/80 rounded border px-2.5 py-1.5',
            )}
          >
            <Suspense
              fallback={
                <pre className="text-muted-foreground font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">
                  {output}
                </pre>
              }
            >
              <LazyMarkdown content={output} />
            </Suspense>
          </div>
          <TruncatedOutputNotice />
        </div>
      )}
    </>
  );
}

type RenderChildToolCall = (item: ToolItem, idx: number) => ReactNode;

interface TaskCardProps {
  parsed: JsonObject;
  output?: string;
  /** The subagent is still working (`pendingToolCallIds`). */
  running?: boolean;
  hideLabel?: boolean;
  childToolCalls?: any[];
  displayTime?: string | null;
  /**
   * Renderer for nested child tool calls. Injected by `ToolCallCard` so that
   * `TaskCard` doesn't have to import `ToolCallCard`/`ToolCallGroup`, which
   * would create a static cycle through the component tree.
   */
  renderChild?: RenderChildToolCall;
}

export const TaskCard = memo(function TaskCard({
  parsed,
  output: rawOutput,
  running: isRunning = false,
  hideLabel,
  childToolCalls,
  displayTime,
  renderChild,
}: TaskCardProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(isRunning);
  // SAFETY: Task and Agent declare description as a string in their input schema.
  const description = (parsed.description as string) ?? '';
  const hasChildren = childToolCalls && childToolCalls.length > 0;
  // While the body shows "Waiting for output…", the spinner sits there instead of the header.
  const showsWaiting = expanded && !hasChildren && isRunning;

  const groupedChildren = useMemo(
    () => (hasChildren ? groupConsecutiveToolCalls(childToolCalls.map((tc: any) => ({ tc }))) : []),
    [hasChildren, childToolCalls],
  );

  return (
    <div
      data-expanded={expanded}
      data-testid="task-card"
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
    >
      <TaskCardHeader
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
        hideLabel={hideLabel}
        description={
          showsCallSummary({ running: isRunning, expanded, hideLabel }) ? description : null
        }
        childCount={childToolCalls?.length ?? 0}
        displayTime={displayTime}
        spinning={isRunning && !showsWaiting}
      />

      {expanded && (
        <ToolContentArea viewportProps={{ className: 'max-h-[60vh]' }}>
          {/* Child tool calls from the subagent (grouped like main thread) */}
          {hasChildren && renderChild && (
            <div className="space-y-1 px-3 py-2">
              {groupedChildren.map((item, idx) => renderChild(item, idx))}
            </div>
          )}

          <TaskResult rawOutput={rawOutput} />

          {/* Waiting state when no children and no output yet */}
          {showsWaiting && (
            <div className="text-muted-foreground/50 flex items-center justify-center gap-2 px-3 py-3 text-xs italic">
              <Spinner size="xs" />
              {t('tools.waitingForOutput')}
            </div>
          )}
        </ToolContentArea>
      )}
    </div>
  );
});

/** The card's toggle row: label, description, child count, time and spinner. */
function TaskCardHeader({
  expanded,
  onToggle,
  hideLabel,
  description,
  childCount,
  displayTime,
  spinning,
}: {
  expanded: boolean;
  onToggle: () => void;
  hideLabel?: boolean;
  /** What the subagent does; null when the header leaves it out. */
  description: string | null;
  childCount: number;
  displayTime?: string | null;
  spinning: boolean;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-testid="task-card-toggle"
      aria-expanded={expanded}
      onClick={onToggle}
      className="hover:bg-accent/30 flex w-full items-center gap-2 overflow-hidden rounded-md px-3 py-1.5 text-left text-sm"
    >
      {!hideLabel && (
        <span className="text-muted-foreground shrink-0 font-mono font-medium">
          {t('tools.subagent')}
        </span>
      )}
      <ToolCardChevron expanded={expanded} />
      {description && <TruncatedText text={description} className="flex-1" />}
      {childCount > 0 && (
        <span className="bg-muted text-muted-foreground text-2xs shrink-0 rounded px-1.5 py-0.5 font-mono">
          {childCount} tool calls
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {displayTime && (
          <span className="text-muted-foreground text-2xs shrink-0 tabular-nums">
            {displayTime}
          </span>
        )}
        {spinning && <Spinner size="sm" tone="muted" />}
      </span>
    </button>
  );
}
