import type { JsonObject } from '@funny/shared/json';
import { ChevronRight, FileText } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PreviewModeToggle } from '@/components/PreviewModeToggle';
import { MessageContent } from '@/components/thread/MessageContent';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAsyncHighlight } from '@/hooks/use-async-highlight';
import { extToHljsLang } from '@/hooks/use-highlight';
import { useResettableState } from '@/hooks/use-resettable-state';
import { isMarkdownFile } from '@/lib/markdown-file';
import { markdownFileBasePath } from '@/lib/markdown-file-links';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/stores/settings-store';

import { FileCopyButton } from './FileCopyButton';
import { ToolContentArea } from './MobileContentPreview';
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

/**
 * Lines of a written file the card shows before "show all". The card starts
 * expanded, and highlight.js wraps every token in a span: a 160-line file was
 * ~1,100 elements, most of a thread's DOM, kept mounted for every Write.
 */
export const WRITE_FILE_PREVIEW_LINES = 40;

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

export function WriteFileCard({
  parsed,
  hideLabel,
  displayTime,
}: {
  parsed: JsonObject;
  hideLabel?: boolean;
  displayTime?: string | null;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const defaultEditor = useSettingsStore((s) => s.defaultEditor);
  // SAFETY: the Write tool declares file_path and content as strings in its input schema.
  const filePath = parsed.file_path as string | undefined;
  const projectPath = useCurrentProjectPath();
  const displayPath = filePath ? makeRelativePath(filePath, projectPath) : undefined;
  // SAFETY: see file_path above; content is a string in the Write input schema.
  const content = parsed.content as string | undefined;
  const ext = filePath ? getFileExtension(filePath).toLowerCase() : '';
  const fileName = filePath ? getFileName(filePath) : 'unknown';
  const isMarkdown = filePath ? isMarkdownFile(filePath) : false;
  const [renderMarkdown, setRenderMarkdown] = useResettableState(isMarkdown, [
    filePath,
    isMarkdown,
  ]);

  const [showAll, setShowAll] = useResettableState(false, [content]);
  const preview = useMemo(
    () => (content == null ? null : writeFilePreview(content, WRITE_FILE_PREVIEW_LINES)),
    [content],
  );
  const hiddenLines = showAll || !preview ? 0 : preview.hiddenLines;
  const shownContent = hiddenLines > 0 ? preview!.text : content;

  const hljsLang = ext ? extToHljsLang(ext) : 'plaintext';
  const highlighted = useAsyncHighlight(shownContent, hljsLang);

  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame max-w-full overflow-hidden rounded-lg text-sm"
    >
      <div className="hover:bg-accent/30 flex w-full items-center gap-2 overflow-hidden rounded-md px-3 py-1.5 text-left text-xs">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex shrink-0 items-center gap-2 text-left"
        >
          <ChevronRight
            className={cn('icon-xs shrink-0 text-muted-foreground', expanded && 'rotate-90')}
          />
          {!hideLabel && <FileText className="icon-xs text-muted-foreground shrink-0" />}
          {!hideLabel && (
            <span className="text-foreground shrink-0 font-mono font-medium">
              {t('tools.writeFile')}
            </span>
          )}
        </button>
        {filePath &&
          (() => {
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
                      className="text-muted-foreground hover:text-primary min-w-0 flex-1 truncate font-mono text-xs hover:underline"
                    >
                      {displayPath}
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openFileInEditor(filePath, defaultEditor)}
                      className="text-muted-foreground hover:text-primary min-w-0 flex-1 cursor-pointer truncate text-left font-mono text-xs hover:underline"
                    >
                      {displayPath}
                    </button>
                  )}
                </TooltipTrigger>
                <TooltipContent>{editorTitle}</TooltipContent>
              </Tooltip>
            );
          })()}
        {displayTime && (
          <span className="text-muted-foreground text-2xs ml-auto shrink-0 tabular-nums">
            {displayTime}
          </span>
        )}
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
            {isMarkdown && renderMarkdown ? (
              <div className="px-3 py-2">
                <MessageContent content={content} basePath={markdownFileBasePath(filePath)} />
              </div>
            ) : highlighted ? (
              <pre className="code-viewer text-foreground/80 px-3 py-2 font-mono text-sm leading-relaxed break-all whitespace-pre-wrap">
                <code
                  className={`hljs language-${hljsLang}`}
                  dangerouslySetInnerHTML={{ __html: highlighted }}
                />
              </pre>
            ) : (
              <pre className="text-foreground/80 px-3 py-2 font-mono text-sm leading-relaxed break-all whitespace-pre-wrap">
                {shownContent}
              </pre>
            )}
            {hiddenLines > 0 && !(isMarkdown && renderMarkdown) && (
              <div className="px-3 pb-2">
                <Button
                  variant="outline"
                  size="2xs"
                  onClick={() => setShowAll(true)}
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
