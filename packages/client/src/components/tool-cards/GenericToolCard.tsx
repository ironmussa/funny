import type { JsonObject } from '@funny/shared/json';
import { Check } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { MessageContent } from '@/components/thread/MessageContent';
import { TodoList } from '@/components/tool-cards/TodoList';
import { getEditorLabel, openFileInEditor, toEditorUri } from '@/components/tool-cards/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { stripAnsi } from '@/lib/ansi-to-html';
import { cn } from '@/lib/utils';
import { useSettingsStore, type Editor } from '@/stores/settings-store';

import { isAgentWorded } from './call-details';
import { showsCallSummary } from './call-summary';
import { codeFieldLanguage } from './code-input';
import { parseMcpResult } from './mcp-tool';
import { FormattedMcpResult } from './McpResultParts';
import { ToolContentArea } from './MobileContentPreview';
import { errorPreview, OutputPreviewLine } from './output-preview';
import { ToolCardChevron } from './ToolCardChevron';
import {
  TOOL_CARD_BODY,
  TOOL_CARD_HEADER,
  TOOL_CARD_HEADER_END,
  TOOL_CARD_TONE,
  ToolCardSummary,
  ToolCardTime,
  ToolCardTitle,
} from './ToolCardHeaderParts';
import { ToolValue } from './ToolValue';
import { TruncatedOutputNotice } from './truncated-output';

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

interface Props {
  name: string;
  parsed: JsonObject;
  output?: string;
  /** The call is still in progress (`pendingToolCallIds`). */
  running?: boolean;
  onRespond?: (answer: string) => void;
  hideLabel?: boolean;
  displayTime: string | null;
  label: string;
  summary: string | null | undefined;
  filePath: string | null;
  displayPath: string | null;
  isTodo: boolean;
  todos: any[] | null;
}

/** A sentence the agent wrote, or a provider's error, which is not what a call does: they stay. */
function alwaysShowsSummary(name: string, worded: boolean): boolean {
  return worded || name === 'ProviderError';
}

/**
 * The fallback "generic" tool card used when no specialized renderer matches.
 * Owns the expand/collapse state, the ANSI-rendered output panel, and the
 * editor-link tooltip in the header. Extracted from ToolCallCard so the
 * parent doesn't import the ScrollArea/Tooltip/MessageContent/ansi-to-html/
 * settings-store cluster.
 */
export function GenericToolCard({
  name,
  parsed,
  output,
  running = false,
  onRespond,
  hideLabel,
  displayTime,
  label,
  summary: callSummary,
  filePath,
  displayPath,
  isTodo,
  todos,
}: Props) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(!!onRespond || isTodo);
  const toggle = () => setExpanded(!expanded);
  const worded = isAgentWorded(name, parsed);
  const showSummary =
    alwaysShowsSummary(name, worded) || showsCallSummary({ running, expanded, hideLabel });
  const summary = showSummary ? callSummary : null;
  const defaultEditor = useSettingsStore((s) => s.defaultEditor);

  // ACP agents (Antigravity, Gemini, …) send images and resources as an MCP
  // result envelope; show those parts instead of the raw JSON.
  const mediaResult = useMemo(() => {
    const result = parseMcpResult(output);
    return result?.parts.some((p) => p.kind !== 'text') ? result : null;
  }, [output]);

  const outputPreview = useMemo(() => {
    if (!output || expanded) return null;
    return errorPreview(stripAnsi(output), parseMcpResult(output));
  }, [output, expanded]);

  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
    >
      <div className={cn(TOOL_CARD_HEADER, 'relative w-full rounded-md text-left')}>
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`}
          className="absolute inset-0 z-0 w-full cursor-pointer rounded-md"
          onClick={toggle}
        />
        <div className="phone:min-h-touch pointer-events-none relative z-10 flex w-full items-center gap-2 overflow-hidden px-3 py-1 text-left text-sm">
          {/* Without a summary a group's row would be blank: it keeps its name. */}
          {(!hideLabel || !summary) && <ToolCardTitle>{label}</ToolCardTitle>}
          <ToolCardChevron expanded={expanded} hideLabel={hideLabel} />
          {summary && filePath && (
            <span className="pointer-events-auto min-w-0">
              <FileLink
                filePath={filePath}
                displayPath={displayPath}
                defaultEditor={defaultEditor}
              />
            </span>
          )}
          {summary && !filePath && name === 'WebFetch' && (
            <ToolCardSummary
              text={summary}
              link
              render={<a href={summary} target="_blank" rel="noopener noreferrer" />}
              onClick={(e) => e.stopPropagation()}
              data-testid="tool-webfetch-url"
            />
          )}
          {summary && !filePath && name !== 'WebFetch' && (
            <ToolCardSummary text={summary} mono={!worded} onClick={toggle} />
          )}
          <span className={TOOL_CARD_HEADER_END}>
            {displayTime && <ToolCardTime running={running}>{displayTime}</ToolCardTime>}
          </span>
        </div>
        {!expanded && outputPreview && (
          <OutputPreviewLine
            text={outputPreview}
            onClick={toggle}
            className="text-muted-foreground/70"
          />
        )}
      </div>
      {expanded && (
        <ToolContentArea viewportProps={{ className: 'max-h-[50vh] scroll-fade-none' }}>
          {isTodo && todos ? (
            <div className={TOOL_CARD_BODY}>
              <TodoList todos={todos} />
            </div>
          ) : (
            <div className={TOOL_CARD_BODY}>
              <div className="space-y-1.5">
                {Object.entries(parsed).map(([key, value]) => (
                  <div key={key}>
                    <div className="text-muted-foreground mb-0.5 text-xs font-semibold uppercase">
                      {key}
                    </div>
                    <div className="border-border/40 bg-background/80 overflow-x-auto rounded border px-2.5 py-1.5">
                      {name === 'WebFetch' && key === 'url' && isString(value) ? (
                        <a
                          href={value}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-foreground/80 hover:text-primary block font-mono text-xs leading-relaxed break-all whitespace-pre-wrap hover:underline"
                          data-testid="tool-webfetch-url-detail"
                        >
                          {value}
                        </a>
                      ) : (
                        <ToolValue value={value} language={codeFieldLanguage(name, key, parsed)} />
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {output && (
                <div className="mt-2">
                  <div className="text-muted-foreground mb-1 text-xs font-semibold uppercase">
                    {t('tools.output')}
                  </div>
                  {mediaResult ? (
                    <div className="border-border/40 bg-background/80 rounded border px-2.5 py-1.5">
                      <FormattedMcpResult result={mediaResult} isError={mediaResult.isError} />
                    </div>
                  ) : name === 'WebFetch' || name === 'WebSearch' ? (
                    <div className="border-border/40 bg-background/80 text-foreground/80 rounded border px-2.5 py-1.5 text-sm">
                      <MessageContent content={output} />
                    </div>
                  ) : (
                    <div className="border-border/40 bg-background/80 rounded border px-2.5 py-1.5">
                      <ToolValue value={output} />
                    </div>
                  )}
                  <TruncatedOutputNotice />
                </div>
              )}
              {onRespond && !output && (
                <div className="flex justify-end pt-2">
                  <button
                    type="button"
                    onClick={() => onRespond('Accepted')}
                    className="bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-1.5 rounded-md px-3 py-1 text-sm font-medium transition-colors"
                  >
                    <Check className="icon-xs" />
                    {t('tools.respond')}
                  </button>
                </div>
              )}
            </div>
          )}
        </ToolContentArea>
      )}
    </div>
  );
}

function FileLink({
  filePath,
  displayPath,
  defaultEditor,
}: {
  filePath: string;
  displayPath: string | null;
  defaultEditor: Editor;
}) {
  const { t } = useTranslation();
  const editorUri = toEditorUri(filePath, defaultEditor);
  const editorTitle = t('tools.openInEditor', {
    editor: getEditorLabel(defaultEditor),
    path: filePath,
  });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {editorUri ? (
          <a
            href={editorUri}
            onClick={(e) => e.stopPropagation()}
            className={cn(
              TOOL_CARD_TONE,
              'hover:text-primary min-w-0 truncate font-mono text-sm hover:underline',
            )}
          >
            {displayPath}
          </a>
        ) : (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openFileInEditor(filePath, defaultEditor);
            }}
            className={cn(
              TOOL_CARD_TONE,
              'hover:text-primary min-w-0 truncate text-left font-mono text-sm hover:underline',
            )}
          >
            {displayPath}
          </button>
        )}
      </TooltipTrigger>
      <TooltipContent>{editorTitle}</TooltipContent>
    </Tooltip>
  );
}
