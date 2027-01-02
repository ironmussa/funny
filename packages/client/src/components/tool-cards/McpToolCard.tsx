import { threadBrowserSessionId } from '@funny/shared';
import type { JsonObject, JsonValue } from '@funny/shared/json';
import { CircleAlert, Globe } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { MediaPreview } from '@/components/MediaPreview';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import type { TooltipCodeProps } from '@/components/ui/tooltip-code';
import { toRawFileSrc } from '@/lib/raw-file-src';
import { cn } from '@/lib/utils';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useOptionalThreadId } from '@/stores/thread-context';

import { showsCallSummary } from './call-summary';
import { getCodeInput } from './code-input';
import { mcpHeaderCode } from './header-code';
import { HighlightedCode } from './HighlightedCode';
import {
  browserRecordingPath,
  formatDurationMs,
  getMcpSummary,
  isBrowserTool,
  mcpToolTitle,
  parseMcpResult,
  spawnedThreadId,
  spawnsInOtherProject,
  type McpResult,
  type McpToolName,
} from './mcp-tool';
import { FormattedMcpResult } from './McpResultParts';
import { ToolContentArea } from './MobileContentPreview';
import { errorPreview, OutputPreviewLine } from './output-preview';
import { SpawnedThreadLink } from './SpawnedThreadLink';
import { ToolCardChevron } from './ToolCardChevron';
import {
  TOOL_CARD_BODY,
  TOOL_CARD_HEADER_END,
  ToolCardSummary,
  ToolCardTime,
  ToolCardTitle,
  toolCardHeader,
} from './ToolCardHeaderParts';
import { ToolValue } from './ToolValue';
import { TruncatedOutputNotice } from './truncated-output';

interface Props {
  mcp: McpToolName;
  parsed: JsonObject;
  output?: string;
  /** The call is still in progress (`pendingToolCallIds`). */
  running?: boolean;
  hideLabel?: boolean;
  /** A row of an open group, which says what its call did even once finished. */
  inGroup?: boolean;
  displayTime: string | null;
}

/** Text a result carries (text parts and resource URIs), for copy and recordings. */
function resultTextOf(result: McpResult | null, output: string | undefined): string {
  if (!result) return output ?? '';
  return (
    result.parts
      // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
      .map((p) => (p.kind === 'text' ? p.text : p.kind === 'resource' ? p.uri : ''))
      .filter(Boolean)
      .join('\n\n')
  );
}

/** What the card shows, derived from the call: its summary, inputs, result and preview. */
function useMcpCardData(
  mcp: McpToolName,
  parsed: JsonObject,
  output: string | undefined,
  expanded: boolean,
) {
  const codeInput = useMemo(() => getCodeInput(parsed, mcp.tool), [parsed, mcp.tool]);
  const result = useMemo(() => parseMcpResult(output), [output]);
  const resultText = useMemo(() => resultTextOf(result, output), [result, output]);
  const summary = useMemo(() => getMcpSummary(parsed, mcp, resultText), [parsed, mcp, resultText]);
  const otherInputs = useMemo(
    () => otherMcpInputs(parsed, [codeInput?.key, summary?.key]),
    [parsed, codeInput, summary],
  );
  const preview = useMemo(() => {
    if (expanded || !output) return null;
    return errorPreview(output, result);
  }, [expanded, output, result]);
  const isError = result?.isError ?? false;
  const childThreadId = isError ? null : spawnedThreadId(mcp, resultText);
  return { summary, codeInput, result, otherInputs, preview, resultText, isError, childThreadId };
}

/**
 * Card for MCP tool calls (`mcp__<server>__<tool>`): the server and tool in
 * the header with the call's title, code inputs highlighted, and the MCP
 * result envelope rendered as its content (markdown, images, resources)
 * rather than raw JSON — the raw output stays one click away.
 */
export function McpToolCard({
  mcp,
  parsed,
  output,
  running,
  hideLabel,
  inGroup,
  displayTime,
}: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { summary, codeInput, result, otherInputs, preview, resultText, isError, childThreadId } =
    useMcpCardData(mcp, parsed, output, open);
  const canExpand = isBrowserTool(mcp) || !!codeInput || otherInputs.length > 0 || !!output;
  const expanded = open && canExpand;
  const label = mcpToolTitle(mcp, t);

  return (
    <div
      data-expanded={expanded}
      className={cn(
        'max-w-full overflow-hidden rounded-lg text-sm',
        isError ? 'border-destructive/50 border' : 'tool-card-frame',
      )}
      data-testid={`mcp-tool-card-${mcp.server}-${mcp.tool}`}
    >
      <McpToolCardHeader
        label={label}
        summaryText={
          summary?.worded ||
          showsCallSummary({ running, expanded, hideLabel: hideLabel || inGroup, canExpand })
            ? (summary?.text ?? null)
            : null
        }
        summaryCode={mcpHeaderCode(summary?.key, codeInput)}
        preview={preview}
        canExpand={canExpand}
        expanded={expanded}
        onToggle={() => setOpen(!expanded)}
        // Without a summary the row would be blank: it keeps its name.
        hideLabel={hideLabel && !!summary}
        isError={isError}
        durationMs={result?.durationMs ?? null}
        running={running}
        displayTime={displayTime}
        action={
          childThreadId ? (
            <SpawnedThreadLink
              threadId={childThreadId}
              otherProject={spawnsInOtherProject(parsed)}
            />
          ) : null
        }
      />

      {expanded && (
        <McpToolCardBody
          mcp={mcp}
          codeInput={codeInput}
          otherInputs={otherInputs}
          output={output}
          result={result}
          resultText={resultText}
          isError={isError}
        />
      )}
    </div>
  );
}

/** Inputs not already shown as the summary or the highlighted code block. */
function otherMcpInputs(
  parsed: JsonObject,
  shownKeys: (string | undefined)[],
): [string, JsonValue][] {
  return Object.entries(parsed).flatMap(([key, value]): [string, JsonValue][] =>
    shownKeys.includes(key) || value === undefined || value === null ? [] : [[key, value]],
  );
}

function McpToolCardBody({
  mcp,
  codeInput,
  otherInputs,
  output,
  result,
  resultText,
  isError,
}: {
  mcp: McpToolName;
  codeInput: ReturnType<typeof getCodeInput>;
  otherInputs: [string, JsonValue][];
  output?: string;
  result: McpResult | null;
  resultText: string;
  isError: boolean;
}) {
  const { t } = useTranslation();
  const [raw, setRaw] = useState(false);
  return (
    <ToolContentArea viewportProps={{ className: 'max-h-[50vh] scroll-fade-none' }}>
      <div className={cn(TOOL_CARD_BODY, 'space-y-2')}>
        {isBrowserTool(mcp) && <ShowInBrowserPanelButton />}
        <BrowserRecordingPreview mcp={mcp} resultText={resultText} isError={isError} />
        {codeInput && (
          <Section label={codeInput.key}>
            <HighlightedCode code={codeInput.code} language={codeInput.language} />
          </Section>
        )}
        {otherInputs.length > 0 && <McpInputList label={t('tools.input')} inputs={otherInputs} />}
        {output && (
          <McpOutputSection
            output={output}
            result={result}
            resultText={resultText}
            isError={isError}
            raw={raw}
            onToggleRaw={() => setRaw(!raw)}
          />
        )}
      </div>
    </ToolContentArea>
  );
}

function McpInputList({ label, inputs }: { label: string; inputs: [string, JsonValue][] }) {
  return (
    <Section label={label}>
      <dl className="space-y-1">
        {inputs.map(([key, value]) => (
          <div key={key} className="flex min-w-0 gap-2">
            <dt className="text-muted-foreground shrink-0 font-mono text-xs">{key}</dt>
            <dd className="min-w-0 flex-1">
              <ToolValue value={value} />
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

function McpToolCardMeta({
  isError,
  durationMs,
  running,
  displayTime,
}: {
  isError: boolean;
  durationMs: number | null;
  running?: boolean;
  displayTime: string | null;
}) {
  const { t } = useTranslation();
  return (
    <span className={TOOL_CARD_HEADER_END}>
      {isError && (
        <CircleAlert
          className="icon-sm text-status-error"
          aria-label={t('tools.mcpError')}
          data-testid="mcp-tool-card-error"
        />
      )}
      {durationMs != null && <ToolCardTime>{formatDurationMs(durationMs)}</ToolCardTime>}
      {displayTime && <ToolCardTime running={running}>{displayTime}</ToolCardTime>}
    </span>
  );
}

function McpToolCardHeader({
  label,
  summaryText,
  summaryCode,
  preview,
  canExpand,
  expanded,
  onToggle,
  hideLabel,
  isError,
  durationMs,
  running,
  displayTime,
  action,
}: {
  label: string;
  summaryText: string | null;
  summaryCode: TooltipCodeProps | null;
  preview: string | null;
  canExpand: boolean;
  expanded: boolean;
  onToggle: () => void;
  hideLabel?: boolean;
  isError: boolean;
  durationMs: number | null;
  running?: boolean;
  displayTime: string | null;
  /** A control beside the title, clickable while the card is collapsed. */
  action?: ReactNode;
}) {
  return (
    <div className={cn(toolCardHeader(canExpand), 'relative w-full rounded-md text-left')}>
      <button
        type="button"
        disabled={!canExpand}
        aria-expanded={canExpand ? expanded : undefined}
        aria-label={`${expanded ? 'Collapse' : 'Expand'} ${label}`}
        className="absolute inset-0 z-0 w-full cursor-pointer rounded-md"
        onClick={onToggle}
        data-testid="mcp-tool-card-toggle"
      />
      <div className="phone:min-h-touch pointer-events-none relative z-10 flex w-full items-center gap-2 overflow-hidden px-3 py-1 text-left text-sm">
        {!hideLabel && <ToolCardTitle>{label}</ToolCardTitle>}
        {canExpand && <ToolCardChevron expanded={expanded} hideLabel={hideLabel} />}
        {summaryText && (
          <ToolCardSummary
            text={summaryText}
            mono={false}
            tooltipCode={summaryCode}
            onClick={canExpand ? onToggle : undefined}
          />
        )}
        {action}
        <McpToolCardMeta
          isError={isError}
          durationMs={durationMs}
          running={running}
          displayTime={displayTime}
        />
      </div>
      {preview && (
        <OutputPreviewLine
          text={preview}
          onClick={onToggle}
          className={isError ? 'text-status-error/80' : 'text-muted-foreground/70'}
        />
      )}
    </div>
  );
}

/** Inline player for the MP4 a `browser_recording_stop` call saved. */
function BrowserRecordingPreview({
  mcp,
  resultText,
  isError,
}: {
  mcp: McpToolName;
  resultText: string;
  isError: boolean;
}) {
  const recording = isError ? null : browserRecordingPath(mcp, resultText);
  if (!recording) return null;
  return (
    <MediaPreview
      src={toRawFileSrc(recording)}
      name={recording.split('/').pop()}
      kind="video"
      className="max-h-80"
    />
  );
}

/** Open the browser panel on the card's thread's (agent-shared) session. */
function ShowInBrowserPanelButton() {
  const { t } = useTranslation();
  const handleAgentOpened = useBrowserPanelStore((s) => s.handleAgentOpened);
  const threadId = useOptionalThreadId();
  if (!threadId) return null;
  return (
    <Button
      variant="outline"
      size="xs"
      onClick={() => {
        useBrowserPanelStore.setState({ open: true });
        handleAgentOpened(threadBrowserSessionId(threadId), threadId, threadId);
      }}
      data-testid="mcp-tool-card-show-in-browser-panel"
    >
      <Globe className="icon-xs" />
      {t('tools.mcp.showInBrowserPanel')}
    </Button>
  );
}

function Section({
  label,
  tone,
  actions,
  children,
}: {
  label: string;
  tone?: 'error';
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div>
      <div className="mb-0.5 flex items-center gap-1">
        <div
          className={cn(
            'text-xs font-semibold uppercase',
            tone === 'error' ? 'text-status-error' : 'text-muted-foreground',
          )}
        >
          {label}
        </div>
        {actions && <div className="ml-auto flex items-center gap-0.5">{actions}</div>}
      </div>
      <div
        className={cn(
          'bg-background/80 overflow-x-auto rounded border px-2.5 py-1.5',
          tone === 'error' ? 'border-destructive/40' : 'border-border/40',
        )}
      >
        {children}
      </div>
    </div>
  );
}

/** The output as parsed JSON, so it is shown highlighted; the text itself when it is not JSON. */
function prettyJson(text: string): JsonValue {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function McpOutputSection({
  output,
  result,
  resultText,
  isError,
  raw,
  onToggleRaw,
}: {
  output: string;
  result: ReturnType<typeof parseMcpResult>;
  resultText: string;
  isError: boolean;
  raw: boolean;
  onToggleRaw: () => void;
}) {
  const { t } = useTranslation();
  const formattedResult = raw ? null : result;
  return (
    <Section
      label={isError ? t('tools.mcpError') : t('tools.output')}
      tone={isError ? 'error' : undefined}
      actions={
        <>
          {result && (
            <Button
              variant="ghost"
              size="xs"
              onClick={onToggleRaw}
              data-testid="mcp-tool-card-raw-toggle"
            >
              {raw ? t('tools.formatted') : t('tools.raw')}
            </Button>
          )}
          <CopyButton
            value={formattedResult ? resultText : output}
            label={t('tools.copy')}
            data-testid="mcp-tool-card-copy"
          />
        </>
      }
    >
      {formattedResult ? (
        <FormattedMcpResult result={formattedResult} isError={isError} />
      ) : (
        <ToolValue value={raw ? prettyJson(output) : output} />
      )}
      <TruncatedOutputNotice />
    </Section>
  );
}
