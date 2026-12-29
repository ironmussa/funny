import type { JsonObject } from '@funny/shared/json';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PreviewModeToggle } from '@/components/PreviewModeToggle';
import { MessageContent } from '@/components/thread/MessageContent';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ensureHighlight, filePathToHljsLang, highlightLine } from '@/hooks/use-highlight';
import { useResettableState } from '@/hooks/use-resettable-state';
import { isMarkdownFile } from '@/lib/markdown-file';
import { markdownFileBasePath } from '@/lib/markdown-file-links';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settings-store';

import { readRange } from './call-details';
import { showsCallSummary } from './call-summary';
import { FileCopyButton } from './FileCopyButton';
import { ToolContentArea } from './MobileContentPreview';
import { ToolCardChevron } from './ToolCardChevron';
import { TOOL_CARD_TONE, ToolCardTime, ToolCardTitle } from './ToolCardHeaderParts';
import { TruncatedOutputNotice } from './truncated-output';
import {
  toEditorUri,
  openFileInEditor,
  getEditorLabel,
  getFileExtension,
  getFileName,
  useCurrentProjectPath,
  // oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- plain utility function, not an Effect service constructor
  makeRelativePath,
} from './utils';

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

const LINE_PREFIX_RE = /^(\s*)(\d+)([→\t])(.*)$/;

interface ParsedLine {
  key: string;
  num: string;
  content: string;
}

function parseLines(raw: string): ParsedLine[] {
  const occurrences = new Map<string, number>();
  return raw.split('\n').map((line) => {
    const m = line.match(LINE_PREFIX_RE);
    const num = m?.[2] ?? '';
    const content = m?.[4] ?? line;
    const identity = `${num}\u0000${content}`;
    const occurrence = occurrences.get(identity) ?? 0;
    occurrences.set(identity, occurrence + 1);
    return { key: `${identity}\u0000${occurrence}`, num, content };
  });
}

/**
 * Strip the "   12→" line-number prefix that the Read tool prepends to each line.
 */
function stripLinePrefix(raw: string): string {
  return raw.replace(/^\s*\d+[→\t]/gm, '');
}

function HighlightedFileContent({ content, filePath }: { content: string; filePath?: string }) {
  // With a path the extension picks the language; without one (e.g. Cursor's
  // ACP reads omit the path), GPU inference works without a language hint.
  const [lang, setLang] = useState<string>(() =>
    filePath ? filePathToHljsLang(filePath) : 'plaintext',
  );
  // New content (or path) is not highlighted until its language is loaded.
  const [langReady, setLangReady] = useResettableState(false, [filePath, content]);

  useEffect(() => {
    let cancelled = false;
    const resolveLangFor = filePath
      ? Promise.resolve(filePathToHljsLang(filePath))
      : Promise.resolve('plaintext');
    resolveLangFor.then(async (detected) => {
      if (cancelled) return;
      setLang(detected);
      const ok = await ensureHighlight(
        parseLines(content)
          .map((line) => line.content)
          .join('\n'),
        detected,
      );
      if (!cancelled) setLangReady(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [filePath, content, setLangReady]);

  const lines = useMemo(() => parseLines(content), [content]);
  const numWidth = useMemo(() => {
    const max = lines.reduce((m, l) => Math.max(m, l.num.length), 0);
    return `${max}ch`;
  }, [lines]);

  return (
    <pre className="hljs code-viewer m-0 px-3 py-2 font-mono text-sm leading-relaxed whitespace-pre">
      {lines.map((line) => (
        <div key={line.key} className="flex">
          {line.num ? (
            <span
              className="text-muted-foreground/60 mr-3 w-[var(--read-file-line-number-width)] shrink-0 text-right select-none"
              style={{ '--read-file-line-number-width': numWidth }}
            >
              {line.num}
            </span>
          ) : null}
          <span
            className="min-w-0 flex-1"
            dangerouslySetInnerHTML={{
              __html: langReady
                ? highlightLine(line.content, lang) || '\u00A0'
                : escapeHtml(line.content) || '\u00A0',
            }}
          />
        </div>
      ))}
    </pre>
  );
}

/** Shown in place of the path when the agent sent none (Cursor ACP, issue #9). */
function PathUnavailableLabel({ className, testId }: { className?: string; testId?: string }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn('text-muted-foreground/60 truncate italic', className)}
      data-testid={testId}
    >
      {t('tools.readFilePathUnavailable')}
    </span>
  );
}

/** Beside the path: which lines or pages were read, when not the whole file. */
function ReadRangeLabel({ parsed, shown }: { parsed: JsonObject; shown: boolean }) {
  const { t } = useTranslation();
  const part = shown ? readRange(parsed) : null;
  if (!part) return null;
  return (
    <span
      className={cn(TOOL_CARD_TONE, 'shrink-0 text-xs tabular-nums')}
      data-testid="read-file-range"
    >
      {t(part.unit === 'pages' ? 'tools.readPages' : 'tools.readLines', { range: part.range })}
    </span>
  );
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// eslint-disable-next-line max-lines-per-function -- collapsible card composes header + body + per-language async highlight; further extraction tracked separately
export function ReadFileCard({
  parsed,
  output,
  running = false,
  hideLabel,
  displayTime,
}: {
  parsed: JsonObject;
  output?: string;
  /** The call is still in progress (`pendingToolCallIds`). */
  running?: boolean;
  hideLabel?: boolean;
  displayTime?: string | null;
}) {
  const { t } = useTranslation();
  const defaultEditor = useSettingsStore((s) => s.defaultEditor);
  // Cursor's ACP reads can arrive with no path at all (upstream metadata bug,
  // issue #9): an absent or empty file_path renders a degraded card.
  const filePath =
    isString(parsed.file_path) && parsed.file_path.length > 0 ? parsed.file_path : undefined;
  const projectPath = useCurrentProjectPath();
  const displayPath = filePath ? makeRelativePath(filePath, projectPath) : undefined;
  const ext = filePath ? getFileExtension(filePath).toLowerCase() : '';
  const fileName = filePath ? getFileName(filePath) : undefined;
  const isMarkdown = filePath ? isMarkdownFile(filePath) : false;
  const hasOutput = isString(output) && output.length > 0;

  const [expanded, setExpanded] = useState(false);
  const [renderMarkdown, setRenderMarkdown] = useResettableState(isMarkdown, [
    filePath,
    isMarkdown,
  ]);

  // Without output the card cannot open, so its file would be shown nowhere.
  const showPath = !hasOutput || showsCallSummary({ running, expanded, hideLabel });

  const cleanContent = useMemo(
    () => (hasOutput ? stripLinePrefix(output!) : ''),
    [hasOutput, output],
  );

  const editorUri = filePath ? toEditorUri(filePath, defaultEditor) : null;
  const editorTitle = filePath
    ? t('tools.openInEditor', {
        editor: getEditorLabel(defaultEditor),
        path: filePath,
      })
    : '';

  const toggle = () => {
    if (hasOutput) setExpanded((v) => !v);
  };

  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
    >
      <div
        className={cn(
          'group/tool-header relative w-full rounded-md text-left',
          hasOutput && 'transition-colors hover:bg-accent/30',
        )}
      >
        <button
          type="button"
          disabled={!hasOutput}
          aria-expanded={hasOutput ? expanded : undefined}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${t('tools.readFile')}`}
          onClick={toggle}
          className="absolute inset-0 z-0 w-full cursor-pointer rounded-md disabled:cursor-default"
        />
        <div className="phone:min-h-touch pointer-events-none relative z-10 flex w-full items-center gap-2 overflow-hidden px-3 py-1 text-left text-sm">
          {!hideLabel && <ToolCardTitle>{t('tools.readFile')}</ToolCardTitle>}
          {hasOutput && <ToolCardChevron expanded={expanded} hideLabel={hideLabel} />}
          {!filePath && showPath && (
            <PathUnavailableLabel className="min-w-0" testId="read-file-path-unavailable" />
          )}
          {filePath && showPath && (
            <Tooltip>
              <TooltipTrigger asChild>
                {editorUri ? (
                  <a
                    href={editorUri}
                    onClick={(e) => e.stopPropagation()}
                    className={cn(
                      TOOL_CARD_TONE,
                      'hover:text-primary pointer-events-auto min-w-0 truncate font-mono text-sm hover:underline',
                    )}
                    data-testid="read-file-open-link"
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
                      'hover:text-primary pointer-events-auto min-w-0 cursor-pointer truncate text-left font-mono text-sm hover:underline',
                    )}
                    data-testid="read-file-open-link"
                  >
                    {displayPath}
                  </button>
                )}
              </TooltipTrigger>
              <TooltipContent>{editorTitle}</TooltipContent>
            </Tooltip>
          )}
          <ReadRangeLabel parsed={parsed} shown={showPath} />
          {displayTime && (
            <ToolCardTime running={running} className="order-2 ml-auto">
              {displayTime}
            </ToolCardTime>
          )}
        </div>
      </div>
      {expanded && hasOutput && (
        <ToolContentArea viewportProps={{ className: 'max-h-[50vh] scroll-fade-none' }}>
          <div className="border-border/30 bg-background sticky top-0 z-10 flex items-center justify-between gap-2 border-b px-3 py-1 backdrop-blur-xs">
            {fileName ? (
              <span className="text-muted-foreground truncate text-xs font-medium">{fileName}</span>
            ) : (
              <PathUnavailableLabel className="text-xs" />
            )}
            <div className="flex shrink-0 items-center gap-1">
              {ext && (
                <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 font-mono text-xs">
                  {ext}
                </span>
              )}
              {isMarkdown && (
                <PreviewModeToggle
                  previewing={renderMarkdown}
                  onToggle={() => setRenderMarkdown((value) => !value)}
                  size="icon-xs"
                  tooltipSide="left"
                  testId="read-file-toggle-markdown"
                />
              )}
              <FileCopyButton content={cleanContent} testId="read-file-copy" stopPropagation />
            </div>
          </div>
          <TruncatedOutputNotice className="px-3" />
          <div>
            {isMarkdown && renderMarkdown ? (
              <div className="px-3 py-2">
                <MessageContent content={cleanContent} basePath={markdownFileBasePath(filePath)} />
              </div>
            ) : (
              <HighlightedFileContent content={output!} filePath={filePath} />
            )}
          </div>
        </ToolContentArea>
      )}
    </div>
  );
}
