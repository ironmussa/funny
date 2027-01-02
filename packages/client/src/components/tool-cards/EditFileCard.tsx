import type { FileDiffSummary, FileStatus } from '@funny/shared';
import { isJsonObject, type JsonObject } from '@funny/shared/json';
import { Maximize2 } from 'lucide-react';
import { useState, useMemo, useCallback, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { askFileDiff } from '@/data/git/diffs';
import { parseDiffOld, parseDiffNew } from '@/lib/diff-parse';
import { isMediaFile } from '@/lib/media-preview';
import { computeUnifiedDiff } from '@/lib/snippet-unified-diff';
import { cn } from '@/lib/utils';
import { useMediaPreviewStore } from '@/stores/media-preview-store';
import { DIFF_ROW_HEIGHT_PX, useSettingsStore } from '@/stores/settings-store';
import { useThreadId } from '@/stores/thread-context';

import { showsCallSummary } from './call-summary';
import { EditFileDiffUnavailable, EditFileInlineDiff, EditFilePathLink } from './EditFileCardParts';
import { ExpandedDiffDialog } from './ExpandedDiffDialog';
import { ToolCardChevron } from './ToolCardChevron';
import {
  TOOL_CARD_HEADER_END,
  TOOL_CARD_TONE,
  ToolCardSummary,
  ToolCardTime,
  ToolCardTitle,
  toolCardHeader,
} from './ToolCardHeaderParts';
import {
  computeInlineDiffSlotHeight,
  useDiffMountOnVisible,
  useLiveFileDiff,
  useSnippetBaseLine,
} from './use-edit-file-diff';
import {
  useCurrentProjectPath,
  // oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- plain utility function, not an Effect service constructor
  makeRelativePath,
} from './utils';

const INLINE_DIFF_CONTEXT_LINES = 3;

interface EditChangeEntry {
  filePath: string;
  oldValue?: string;
  newValue?: string;
  rawDiff?: string;
  status: FileStatus;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function normalizeUnifiedDiff(filePath: string, diff: string): string {
  if (diff.startsWith('diff --git') || diff.startsWith('--- ')) return diff;
  return `--- a/${filePath}\n+++ b/${filePath}\n${diff}`;
}

/** The file status a change reports in `change[key]` (`type` in Claude edits, `kind` in Codex). */
function statusForChangeType(
  change: { type?: unknown; kind?: unknown },
  key: 'type' | 'kind',
): FileStatus {
  const type = change[key];
  if (type === 'add' || type === 'create') return 'added';
  if (type === 'delete' || type === 'remove') return 'deleted';
  if (type === 'move' || type === 'rename') return 'renamed';
  return 'modified';
}

function firstStringField(parsed: JsonObject, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = parsed[key];
    if (isString(value)) return value;
  }
  return undefined;
}

function firstNonEmptyStringField(parsed: JsonObject, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = parsed[key];
    if (isString(value) && value.length > 0) return value;
  }
  return undefined;
}

const SINGLE_FILE_PATH_KEYS = ['file_path', 'Path', 'path'] as const;
const OLD_TEXT_KEYS = ['old_string', 'Target', 'oldText', 'old_text', 'oldString'] as const;
const NEW_TEXT_KEYS = [
  'new_string',
  'Replacement',
  'newText',
  'new_text',
  'newString',
  'Content',
  'content',
] as const;

function getEditChangeEntries(parsed: JsonObject): EditChangeEntry[] {
  const changes = parsed.changes;
  if (isJsonObject(changes)) {
    const entries: EditChangeEntry[] = [];
    for (const [filePath, rawChange] of Object.entries(changes)) {
      if (!filePath || !isJsonObject(rawChange)) continue;

      const status = statusForChangeType(rawChange, 'type');
      const unifiedDiff = rawChange.unified_diff;
      if (isString(unifiedDiff) && unifiedDiff.trim()) {
        const rawDiff = normalizeUnifiedDiff(filePath, unifiedDiff);
        entries.push({
          filePath,
          oldValue: parseDiffOld(rawDiff),
          newValue: parseDiffNew(rawDiff),
          rawDiff,
          status,
        });
        continue;
      }

      const content = rawChange.content;
      if (isString(content)) {
        entries.push({
          filePath,
          oldValue: status === 'deleted' ? content : '',
          newValue: status === 'deleted' ? '' : content,
          status,
        });
      } else {
        // Keep entries without a captured patch so the client can still
        // request the live diff for legacy SDK events.
        entries.push({ filePath, status });
      }
    }
    if (entries.length > 0) return entries;
  }

  // `@openai/codex-sdk` reports a completed file change as a lightweight
  // array of `{ path, kind }` objects. It intentionally does not include the
  // patch text, so retain the paths here and load the actual diff on demand.
  if (Array.isArray(changes)) {
    return changes.flatMap((change) => {
      if (!isJsonObject(change) || !isString(change.path) || !change.path) return [];
      return [{ filePath: change.path, status: statusForChangeType(change, 'kind') }];
    });
  }

  const filePath = firstNonEmptyStringField(parsed, SINGLE_FILE_PATH_KEYS);
  if (!filePath) return [];
  const oldString = firstStringField(parsed, OLD_TEXT_KEYS);
  const newString = firstStringField(parsed, NEW_TEXT_KEYS);
  if (newString === undefined) {
    // Keep path-only edits (e.g. ACP providers whose initial tool_call had
    // file_path without inline diff text) so the header renders the file path
    // and expanding fetches the live Git diff on demand.
    return [{ filePath, status: 'modified' }];
  }
  const oldValue = oldString ?? '';
  return [
    {
      filePath,
      oldValue,
      newValue: newString,
      status: oldString !== undefined ? 'modified' : 'added',
    },
  ];
}

/** The diff dialog's file list and its raw diffs, when an edit touched several files. */
interface DialogDiffData {
  dialogFiles?: FileDiffSummary[];
  diffCache?: Map<string, string>;
}

function getDialogDiffData(changeEntries: EditChangeEntry[]): DialogDiffData {
  const dialogFiles =
    changeEntries.length > 1
      ? changeEntries.map((entry) => ({
          path: entry.filePath,
          status: entry.status,
          staged: false,
        }))
      : undefined;
  const entriesWithRawDiff = changeEntries.filter((entry) => entry.rawDiff);
  const diffCache =
    entriesWithRawDiff.length > 0
      ? new Map(entriesWithRawDiff.map((entry) => [entry.filePath, entry.rawDiff!]))
      : undefined;
  return { dialogFiles, diffCache };
}

/**
 * The absolute path of an edited media file (PDF, image, …), which has no text
 * diff, or undefined for any other file. `diffFilePath` is relative to the
 * worktree unless the file lies outside it.
 */
function mediaPreviewPath(
  diffFilePath: string | undefined,
  projectPath: string | undefined,
): string | undefined {
  if (!diffFilePath || !isMediaFile(diffFilePath)) return undefined;
  if (!projectPath || /^([a-zA-Z]:)?[\\/]/.test(diffFilePath)) return diffFilePath;
  return `${projectPath}/${diffFilePath}`;
}

/** Opens the edited media file in the media preview; undefined for any other file. */
function useMediaPreviewOpener(
  diffFilePath: string | undefined,
  projectPath: string | undefined,
): (() => void) | undefined {
  const mediaPath = mediaPreviewPath(diffFilePath, projectPath);
  const open = useCallback(() => {
    if (mediaPath) useMediaPreviewStore.getState().open(mediaPath);
  }, [mediaPath]);
  return mediaPath ? open : undefined;
}

/** Beside the path: the edit replaced every occurrence, not one. */
function ReplaceAllLabel({ parsed, shown }: { parsed: JsonObject; shown: boolean }) {
  const { t } = useTranslation();
  if (!shown || parsed.replace_all !== true) return null;
  return (
    <span className={cn(TOOL_CARD_TONE, 'shrink-0 text-xs')} data-testid="edit-file-replace-all">
      {t('tools.editReplaceAll')}
    </span>
  );
}

/** The edited file, or what the call says it does when it names none. */
function EditFileSummary({
  filePath,
  description,
  onToggle,
  ...link
}: Omit<ComponentProps<typeof EditFilePathLink>, 'filePath'> & {
  filePath: string | undefined;
  description: string | undefined;
  onToggle?: () => void;
}) {
  if (filePath) {
    return (
      <span className="pointer-events-auto flex min-w-0 items-center">
        <EditFilePathLink filePath={filePath} {...link} />
      </span>
    );
  }
  return description ? <ToolCardSummary text={description} onClick={onToggle} /> : null;
}

/** What an open card shows: the diff, that it loads, or that it could not be read. */
function EditFileCardBody({
  hasDiff,
  isDiffLoading,
  isDiffUnavailable,
  onRetry,
  ...diff
}: ComponentProps<typeof EditFileInlineDiff> & {
  hasDiff: boolean;
  isDiffLoading: boolean;
  isDiffUnavailable: boolean;
  onRetry: (path: string) => void;
}) {
  const { filePath } = diff;
  if (hasDiff) return <EditFileInlineDiff {...diff} />;
  if (isDiffLoading) {
    return (
      <div
        className="border-border/40 bg-muted/20 h-16 animate-pulse border-t"
        data-testid="edit-file-inline-diff-loading"
      />
    );
  }
  if (!isDiffUnavailable || !filePath) return null;
  return <EditFileDiffUnavailable onRetry={() => onRetry(filePath)} />;
}

export function EditFileCard({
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
  const defaultEditor = useSettingsStore((s) => s.defaultEditor);
  const fontSize = useSettingsStore((s) => s.fontSize);
  const projectPath = useCurrentProjectPath();
  const changeEntries = useMemo(() => getEditChangeEntries(parsed), [parsed]);
  const [requestedFilePath, setRequestedFilePath] = useState<string | null>(null);
  const activeEntry =
    changeEntries.find((entry) => entry.filePath === requestedFilePath) ?? changeEntries[0];
  const filePath = activeEntry?.filePath;
  const fallbackDescription = !filePath
    ? firstNonEmptyStringField(parsed, ['description'])
    : undefined;
  // Codex reports absolute paths when its working directory is absolute, while
  // the Git endpoint (and native Git implementation) expects a path relative
  // to the thread worktree.
  const diffFilePath = filePath ? makeRelativePath(filePath, projectPath) : undefined;
  const displayPath = filePath
    ? `${makeRelativePath(filePath, projectPath)}${changeEntries.length > 1 ? ` +${changeEntries.length - 1}` : ''}`
    : undefined;
  const { dialogFiles, diffCache } = useMemo(
    () => getDialogDiffData(changeEntries),
    [changeEntries],
  );

  const threadId = useThreadId();

  // hideLabel selects the initial uncontrolled state; user toggles own expansion after mount.
  // react-doctor-disable-next-line no-derived-useState
  const [open, setOpen] = useState(!hideLabel);
  const [showExpandedDiff, setShowExpandedDiff] = useState(false);
  const openExpandedDiff = useCallback(() => setShowExpandedDiff(true), [setShowExpandedDiff]);
  const openMediaPreview = useMediaPreviewOpener(diffFilePath, projectPath);

  const {
    oldString,
    newString,
    rawDiff,
    hasCapturedDiff,
    loadsLiveDiff,
    isDiffLoading,
    isDiffUnavailable,
    retryDiff,
  } = useLiveFileDiff({ expanded: open, activeEntry, diffFilePath, threadId });

  const { diffMounted, diffSlotRef } = useDiffMountOnVisible(open);
  const snippetBaseLine = useSnippetBaseLine({
    diffMounted,
    rawDiff,
    filePath,
    newString,
    projectPath,
  });

  const requestFullDiff = useCallback(
    async (
      path: string,
    ): Promise<{ oldValue: string; newValue: string; rawDiff?: string } | null> => {
      if (!threadId) return null;
      const result = await askFileDiff(
        { threadId, projectModeId: null },
        { path: makeRelativePath(path, projectPath), staged: false, context: 'full' },
      );
      if (result.isOk()) {
        return {
          oldValue: parseDiffOld(result.value.diff),
          newValue: parseDiffNew(result.value.diff),
          rawDiff: result.value.diff,
        };
      }
      return null;
    },
    [projectPath, threadId],
  );

  const hasDiff = useMemo(() => {
    return (
      !!activeEntry &&
      oldString != null &&
      newString != null &&
      oldString !== newString &&
      (!rawDiff || hasCapturedDiff)
    );
  }, [activeEntry, hasCapturedDiff, oldString, newString, rawDiff]);
  const canExpand = hasDiff || loadsLiveDiff;
  const expanded = open && canExpand;
  const showSummary = showsCallSummary({ running, expanded, hideLabel, canExpand });

  const unifiedDiff = useMemo(() => {
    if (!hasDiff) return '';
    if (rawDiff) return rawDiff;
    return computeUnifiedDiff(oldString || '', newString || '', snippetBaseLine);
  }, [hasDiff, oldString, newString, rawDiff, snippetBaseLine]);
  const inlineDiffSlotHeight = useMemo(() => {
    if (!hasDiff) return undefined;
    return computeInlineDiffSlotHeight(
      unifiedDiff,
      DIFF_ROW_HEIGHT_PX[fontSize],
      INLINE_DIFF_CONTEXT_LINES,
    );
  }, [fontSize, hasDiff, unifiedDiff]);

  return (
    <div
      data-expanded={expanded}
      className="tool-card-frame w-full min-w-0 overflow-hidden rounded-lg text-sm"
    >
      <div className="flex w-full items-center overflow-hidden">
        <div
          className={cn(
            toolCardHeader(canExpand),
            'relative flex min-w-0 flex-1 items-center overflow-hidden rounded-md',
          )}
        >
          <button
            type="button"
            disabled={!canExpand}
            aria-expanded={canExpand ? expanded : undefined}
            aria-label={t('tools.editFile')}
            onClick={() => setOpen(!expanded)}
            className="absolute inset-0 z-0 w-full cursor-pointer rounded-md"
          />
          <div className="phone:min-h-touch pointer-events-none relative z-10 flex min-w-0 flex-1 items-center gap-2 overflow-hidden px-3 py-1 text-left text-sm">
            {!hideLabel && <ToolCardTitle>{t('tools.editFile')}</ToolCardTitle>}
            {canExpand && <ToolCardChevron expanded={expanded} hideLabel={hideLabel} />}
            {showSummary && (
              <EditFileSummary
                filePath={filePath}
                displayPath={displayPath}
                hasDiff={hasDiff}
                defaultEditor={defaultEditor}
                onExpand={openExpandedDiff}
                onPreview={openMediaPreview}
                description={fallbackDescription}
                onToggle={canExpand ? () => setOpen(!expanded) : undefined}
              />
            )}
            <ReplaceAllLabel parsed={parsed} shown={showSummary} />
            <span className={TOOL_CARD_HEADER_END}>
              {displayTime && <ToolCardTime running={running}>{displayTime}</ToolCardTime>}
            </span>
          </div>
        </div>
        {hasDiff && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="muted"
                size="icon-xs"
                onClick={() => setShowExpandedDiff(true)}
                className="mr-1 shrink-0"
              >
                <Maximize2 className="icon-sm" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">{t('review.expand', 'Expand')}</TooltipContent>
          </Tooltip>
        )}
      </div>
      {expanded && (
        <EditFileCardBody
          hasDiff={hasDiff}
          isDiffLoading={isDiffLoading}
          isDiffUnavailable={isDiffUnavailable}
          onRetry={retryDiff}
          slotRef={diffSlotRef}
          slotHeight={inlineDiffSlotHeight}
          diffMounted={diffMounted}
          unifiedDiff={unifiedDiff}
          filePath={filePath}
          contextLines={INLINE_DIFF_CONTEXT_LINES}
          onExpand={openExpandedDiff}
        />
      )}
      <ExpandedDiffDialog
        open={showExpandedDiff}
        onOpenChange={setShowExpandedDiff}
        filePath={filePath || ''}
        oldValue={oldString || ''}
        newValue={newString || ''}
        baseLine={snippetBaseLine}
        files={dialogFiles}
        onFileSelect={dialogFiles ? setRequestedFilePath : undefined}
        diffCache={diffCache}
        basePath={projectPath}
        onRequestFullDiff={requestFullDiff}
      />
    </div>
  );
}
