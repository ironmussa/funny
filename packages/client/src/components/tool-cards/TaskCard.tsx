import type { JsonObject } from '@funny/shared/json';
import { Suspense, lazy, useState, useMemo, memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/spinner';
import {
  remarkPlugins,
  baseMarkdownComponents,
  markdownProseClassName,
} from '@/lib/markdown-components';
import { groupConsecutiveToolCalls, type ToolItem } from '@/lib/render-items';
import { cn } from '@/lib/utils';

import { subagentFields } from './call-details';
import { CallFields } from './CallFields';
import { ToolContentArea } from './MobileContentPreview';
import { ToolCardChevron } from './ToolCardChevron';
import {
  TOOL_CARD_HEADER_END,
  TOOL_CARD_TONE,
  ToolCardSummary,
  ToolCardTime,
  ToolCardTitle,
  toolCardHeader,
} from './ToolCardHeaderParts';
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
  const [open, setOpen] = useState(isRunning);
  // SAFETY: Task and Agent declare description as a string in their input schema.
  const description = (parsed.description as string) ?? '';
  const hasChildren = !!childToolCalls && childToolCalls.length > 0;
  // A subagent that has done nothing yet has no body: the header's spinner says it runs.
  const canExpand = hasChildren || !!rawOutput;
  const expanded = open && canExpand;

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
        canExpand={canExpand}
        expanded={expanded}
        onToggle={() => setOpen(!expanded)}
        hideLabel={hideLabel}
        description={description}
        childCount={childToolCalls?.length ?? 0}
        displayTime={displayTime}
        spinning={isRunning}
      />

      {expanded && (
        <ToolContentArea viewportProps={{ className: 'max-h-[60vh]' }}>
          <CallFields fields={subagentFields(parsed)} className="pt-2" />

          {/* Child tool calls from the subagent (grouped like main thread) */}
          {hasChildren && renderChild && (
            <div className="space-y-1 px-3 py-2">
              {groupedChildren.map((item, idx) => renderChild(item, idx))}
            </div>
          )}

          <TaskResult rawOutput={rawOutput} />
        </ToolContentArea>
      )}
    </div>
  );
});

/** The card's toggle row: label, description, child count, time and spinner. */
function TaskCardHeader({
  canExpand,
  expanded,
  onToggle,
  hideLabel,
  description,
  childCount,
  displayTime,
  spinning,
}: {
  /** False while there is nothing to open: the row is then not a control. */
  canExpand: boolean;
  expanded: boolean;
  onToggle: () => void;
  hideLabel?: boolean;
  /** What the subagent does, in the agent's words; empty when it did not say. */
  description: string;
  childCount: number;
  displayTime?: string | null;
  spinning: boolean;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-testid="task-card-toggle"
      disabled={!canExpand}
      aria-expanded={canExpand ? expanded : undefined}
      onClick={onToggle}
      className={cn(
        toolCardHeader(canExpand),
        'flex w-full items-center gap-2 overflow-hidden rounded-md px-3 py-1 text-left text-sm phone:min-h-touch',
      )}
    >
      {!hideLabel && <ToolCardTitle>{t('tools.subagent')}</ToolCardTitle>}
      {canExpand && <ToolCardChevron expanded={expanded} hideLabel={hideLabel} />}
      {description && <ToolCardSummary text={description} mono={false} />}
      {childCount > 0 && (
        <span
          className={cn(
            'bg-muted-foreground/15 shrink-0 rounded-full px-1.5 text-xs leading-4 font-medium',
            TOOL_CARD_TONE,
          )}
        >
          {childCount} tool calls
        </span>
      )}
      <span className={TOOL_CARD_HEADER_END}>
        {displayTime && <ToolCardTime running={spinning}>{displayTime}</ToolCardTime>}
        {spinning && <Spinner size="sm" tone="muted" />}
      </span>
    </button>
  );
}
