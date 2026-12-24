import type { JsonObject } from '@funny/shared/json';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PreviewModeToggle } from '@/components/PreviewModeToggle';
import { MessageContent } from '@/components/thread/MessageContent';
import { Button } from '@/components/ui/button';
import { useAsyncHighlight } from '@/hooks/use-async-highlight';
import { extToHljsLang } from '@/hooks/use-highlight';
import { useResettableState } from '@/hooks/use-resettable-state';
import { isMarkdownFile } from '@/lib/markdown-file';
import { markdownFileBasePath } from '@/lib/markdown-file-links';
import { useSettingsStore } from '@/stores/settings-store';

import { showsCallSummary } from './call-summary';
import { EditFilePathLink } from './EditFileCardParts';
import { FileCopyButton } from './FileCopyButton';
import { ToolContentArea } from './MobileContentPreview';
import { ToolCardChevron } from './ToolCardChevron';
import {
  getFileExtension,
  getFileName,
  useCurrentProjectPath,
  // oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- plain utility function, not an Effect service constructor
  makeRelativePath,
} from './utils';

/**
 * Lines of a written file the card shows before "show all". The card starts
 * expanded, and highlight.js wraps every token in a span: a 160-line file was
 * ~1,100 elements, most of a thread's DOM, kept mounted for every Write.
 */
export const WRITE_FILE_PREVIEW_LINES = 40;

const noop = () => {};

/** What a Write card shows of a file: its first lines, and how many it left out. */
export interface WriteFilePreview {
  text: string;
  hiddenLines: number;
}

/** The first `maxLines` lines of `content`, and how many lines were left out. */
export function writeFilePreview(content: string, maxLines: number): WriteFilePreview {
  const lines = content.split('\n');
  if (lines.length <= maxLines) return { text: content, hiddenLines: 0 };
  return { text: lines.slice(0, maxLines).join('\n'), hiddenLines: lines.length - maxLines };
}

/** The fields of a Write tool call the card reads. */
function writeFileFields(parsed: JsonObject) {
  // SAFETY: the Write tool declares file_path and content as strings in its input schema.
  const filePath = parsed.file_path as string | undefined;
  // SAFETY: see file_path above; content is a string in the Write input schema.
  const content = parsed.content as string | undefined;
  if (!filePath) return { filePath, content, ext: '', fileName: 'unknown', isMarkdown: false };
  return {
    filePath,
    content,
    ext: getFileExtension(filePath).toLowerCase(),
    fileName: getFileName(filePath),
    isMarkdown: isMarkdownFile(filePath),
  };
}

/** The part of the file the card shows, until the user asks for all of it. */
function useWriteFilePreview(content: string | undefined) {
  const [showsAll, setShowsAll] = useResettableState(false, [content]);
  const preview = useMemo(
    () => (content == null ? null : writeFilePreview(content, WRITE_FILE_PREVIEW_LINES)),
    [content],
  );
  const hiddenLines = showsAll || !preview ? 0 : preview.hiddenLines;
  return {
    hiddenLines,
    shownContent: hiddenLines > 0 && preview ? preview.text : content,
    showAll: () => setShowsAll(true),
  };
}

/** The file's text: rendered Markdown, highlighted code, or plain text while it highlights. */
function WriteFileText({
  content,
  shownContent,
  filePath,
  markdown,
  highlighted,
  hljsLang,
}: {
  content: string;
  shownContent: string | undefined;
  filePath: string | undefined;
  markdown: boolean;
  highlighted: string | null | undefined;
  hljsLang: string;
}) {
  if (markdown) {
    return (
      <div className="px-3 py-2">
        <MessageContent content={content} basePath={markdownFileBasePath(filePath)} />
      </div>
    );
  }
  if (highlighted) {
    return (
      <pre className="code-viewer text-foreground/80 px-3 py-2 font-mono text-sm leading-relaxed break-all whitespace-pre-wrap">
        <code
          className={`hljs language-${hljsLang}`}
          dangerouslySetInnerHTML={{ __html: highlighted }}
        />
      </pre>
    );
  }
  return (
    <pre className="text-foreground/80 px-3 py-2 font-mono text-sm leading-relaxed break-all whitespace-pre-wrap">
      {shownContent}
    </pre>
  );
}

export function WriteFileCard({
  parsed,
  running = false,
  hideLabel,
  displayTime,
}: {
  parsed: JsonObject;
  /** The call is still in progress (`pendingToolCallIds`). */
  running?: boolean;
  hideLabel?: boolean;
  displayTime?: string | null;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const defaultEditor = useSettingsStore((s) => s.defaultEditor);
  const { filePath, content, ext, fileName, isMarkdown } = writeFileFields(parsed);
  const projectPath = useCurrentProjectPath();
  const displayPath = filePath ? makeRelativePath(filePath, projectPath) : undefined;
  const [renderMarkdown, setRenderMarkdown] = useResettableState(isMarkdown, [
    filePath,
    isMarkdown,
  ]);
  const { hiddenLines, shownContent, showAll } = useWriteFilePreview(content);

  const hljsLang = ext ? extToHljsLang(ext) : 'plaintext';
  const highlighted = useAsyncHighlight(shownContent, hljsLang);
  const showsMarkdown = isMarkdown && renderMarkdown;

  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
    >
      <div className="hover:bg-accent/30 relative w-full rounded-md text-left">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${t('tools.writeFile')}`}
          onClick={() => setExpanded(!expanded)}
          className="absolute inset-0 z-0 w-full cursor-pointer rounded-md"
        />
        <div className="pointer-events-none relative z-10 flex w-full items-center gap-2 overflow-hidden px-3 py-1.5 text-left text-sm">
          {!hideLabel && (
            <span className="text-muted-foreground shrink-0 font-mono font-medium">
              {t('tools.writeFile')}
            </span>
          )}
          <ToolCardChevron expanded={expanded} />
          {filePath && showsCallSummary({ running, expanded, hideLabel }) && (
            <span className="pointer-events-auto flex min-w-0 items-center">
              <EditFilePathLink
                filePath={filePath}
                displayPath={displayPath}
                hasDiff={false}
                defaultEditor={defaultEditor}
                onExpand={noop}
              />
            </span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {displayTime && (
              <span className="text-muted-foreground text-2xs shrink-0 tabular-nums">
                {displayTime}
              </span>
            )}
          </span>
        </div>
      </div>
      {expanded && content != null && (
        <ToolContentArea viewportProps={{ className: 'max-h-[50vh] scroll-fade-none' }}>
          <div className="border-border/30 bg-background sticky top-0 z-10 flex items-center justify-between gap-2 border-b px-3 py-1 backdrop-blur-xs">
            <span className="text-muted-foreground truncate text-xs font-medium">{fileName}</span>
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
                  testId="write-file-toggle-markdown"
                />
              )}
              <FileCopyButton content={content} testId="write-file-copy" />
            </div>
          </div>
          <div>
            <WriteFileText
              content={content}
              shownContent={shownContent}
              filePath={filePath}
              markdown={showsMarkdown}
              highlighted={highlighted}
              hljsLang={hljsLang}
            />
            {hiddenLines > 0 && !showsMarkdown && (
              <div className="px-3 pb-2">
                <Button
                  variant="outline"
                  size="2xs"
                  onClick={showAll}
                  data-testid="write-file-show-all"
                >
                  {t('tools.showAllLines', { count: hiddenLines })}
                </Button>
              </div>
            )}
          </div>
        </ToolContentArea>
      )}
    </div>
  );
}
