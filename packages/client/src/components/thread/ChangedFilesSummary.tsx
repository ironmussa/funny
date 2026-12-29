import type { FileDiffSummary } from '@funny/shared';
import { FileDiff, RotateCcw } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { DiffStats } from '@/components/DiffStats';
import { ExpandedDiffDialog } from '@/components/tool-cards/ExpandedDiffDialog';
import { ToolCardChevron } from '@/components/tool-cards/ToolCardChevron';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { gitCommands } from '@/data/git/commands';
import { askFileDiff } from '@/data/git/diffs';
import { countDiffStats, parseDiffNew, parseDiffOld } from '@/lib/diff-parse';
import { isMediaFile } from '@/lib/media-preview';
import { useMediaPreviewStore } from '@/stores/media-preview-store';

import { useCurrentProjectPath } from '../tool-cards/utils';
import { EventCard, EventCardBar, EventCardBody, EventCardIcon } from './EventCard';

/** Rows shown at first, and added by each "Show more" click. */
const CHANGED_FILES_PAGE_SIZE = 20;

/**
 * Compact summary of the files modified during one session (user turn → agent
 * run). Rendered at the end of each session in the message stream so the user
 * can scroll up and see what changed where. Opens the same single-file diff
 * popup the thread's Edit/Write tool cards use on file click (no file explorer
 * sidebar), and offers a one-click Undo that reverts that session's files.
 */
export function ChangedFilesSummary({
  threadId,
  files,
  running = false,
  fallbackDiffs,
}: {
  threadId: string;
  /** The files changed in this session (already resolved to working-tree diff stats). */
  files: FileDiffSummary[];
  /** While the agent is running, revert actions are disabled to avoid racing live edits. */
  running?: boolean;
  /** Per-session tool-call diffs used when the live working-tree diff is empty. */
  fallbackDiffs?: Map<string, string>;
}) {
  const { t } = useTranslation();
  // Closed at first, like the tool cards: the header already says how much changed.
  const [expanded, setExpanded] = useState(false);
  const [reverting, setReverting] = useState(false);
  // A session can touch hundreds of files (codemods); render them a page at a time.
  const [visibleCount, setVisibleCount] = useState(CHANGED_FILES_PAGE_SIZE);

  // ── Diff popup state — same single-file dialog the Edit/Write tool cards use ──
  const [expandedFile, setExpandedFile] = useState<string | null>(null);
  const [diffCache, setDiffCache] = useState<Map<string, string>>(new Map());
  const [loadingDiff, setLoadingDiff] = useState<string | null>(null);

  // A snapshot taken after the session committed (or reverted) its changes sees
  // a clean working tree, so its rows arrive stat-less — the +/- would silently
  // disappear from the card. Backfill those rows from the session's tool-call
  // diffs, the same source the diff popup already falls back to.
  const effectiveFiles = useMemo(() => {
    if (!fallbackDiffs?.size) return files;
    return files.map((f) => {
      if (f.additions != null || f.deletions != null) return f;
      const fallback = fallbackDiffs.get(f.path);
      if (!fallback) return f;
      const { additions, deletions } = countDiffStats(fallback);
      if (additions === 0 && deletions === 0) return f;
      return { ...f, additions, deletions };
    });
  }, [files, fallbackDiffs]);

  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const f of effectiveFiles) {
      additions += f.additions ?? 0;
      deletions += f.deletions ?? 0;
    }
    return { additions, deletions };
  }, [effectiveFiles]);

  const loadDiffForFile = useCallback(
    async (filePath: string) => {
      if (!threadId || diffCache.has(filePath)) return;
      const summary = files.find((s) => s.path === filePath);
      if (!summary) return;
      setLoadingDiff(filePath);
      const result = await askFileDiff(
        { threadId, projectModeId: null },
        { path: filePath, staged: summary.staged },
      );
      if (result.isOk()) {
        const diff = result.value.diff || fallbackDiffs?.get(filePath) || '';
        setDiffCache((prev) => new Map(prev).set(filePath, diff));
      } else if (fallbackDiffs?.has(filePath)) {
        setDiffCache((prev) => new Map(prev).set(filePath, fallbackDiffs.get(filePath)!));
      }
      setLoadingDiff((prev) => (prev === filePath ? null : prev));
    },
    [threadId, diffCache, files, fallbackDiffs],
  );

  const basePath = useCurrentProjectPath();

  // A media file (PDF, image, audio, video) has no text diff: open it in the
  // media preview instead. Any other file opens its diff, which starts loading
  // unless it is already cached.
  const expandFile = useCallback(
    (filePath: string) => {
      if (basePath && isMediaFile(filePath)) {
        useMediaPreviewStore.getState().open(`${basePath}/${filePath}`);
        return;
      }
      setExpandedFile(filePath);
      void loadDiffForFile(filePath);
    },
    [basePath, loadDiffForFile],
  );

  const requestFullDiff = useCallback(
    async (
      path: string,
    ): Promise<{ oldValue: string; newValue: string; rawDiff?: string } | null> => {
      if (!threadId) return null;
      const summary = files.find((s) => s.path === path);
      if (!summary) return null;
      const result = await askFileDiff(
        { threadId, projectModeId: null },
        { path, staged: summary.staged, context: 'full' },
      );
      const diff = result.isOk()
        ? result.value.diff || fallbackDiffs?.get(path)
        : fallbackDiffs?.get(path);
      if (diff) {
        return {
          oldValue: parseDiffOld(diff),
          newValue: parseDiffNew(diff),
          rawDiff: diff,
        };
      }
      return null;
    },
    [threadId, files, fallbackDiffs],
  );

  if (files.length === 0) return null;

  const handleUndoAll = async () => {
    setReverting(true);
    const result = await gitCommands.revertFiles(
      { threadId, projectModeId: null },
      files.map((f) => f.path),
    );
    setReverting(false);
    if (result.isErr()) {
      toast.error(t('review.revertFailed', { message: result.error.message }));
    } else {
      toast.success(
        t('thread.changedFilesReverted', {
          count: files.length,
          defaultValue: '{{count}} files reverted',
        }),
      );
    }
  };

  const expandedDiffContent = expandedFile ? diffCache.get(expandedFile) : undefined;
  const visibleFiles = effectiveFiles.slice(0, visibleCount);
  const hiddenCount = effectiveFiles.length - visibleFiles.length;

  return (
    <EventCard padding="none" data-testid="changed-files-summary">
      {/* Header: "N files changed +A -D" + Undo */}
      <EventCardBar>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          data-testid="changed-files-toggle"
        >
          <EventCardIcon icon={FileDiff} />
          <span className="text-foreground font-medium">
            {t('thread.changedFilesCount', {
              count: files.length,
              defaultValue: '{{count}} files changed',
            })}
          </span>
          <ToolCardChevron expanded={expanded} />
          <DiffStats linesAdded={totals.additions} linesDeleted={totals.deletions} />
        </button>
        <Button
          variant="muted"
          size="xs"
          onClick={handleUndoAll}
          disabled={reverting || running}
          gap="tight"
          data-testid="changed-files-undo"
        >
          <Spinner icon={RotateCcw} size="xs" spinning={reverting} />
          {t('thread.changedFilesUndo', 'Undo')}
        </Button>
      </EventCardBar>

      {/* Per-file rows — click a name to open the thread's diff popup */}
      {expanded && (
        <EventCardBody className="flex flex-col gap-0.5">
          {visibleFiles.map((f) => (
            <div
              key={f.path}
              data-testid={`changed-files-row-${f.path}`}
              // min-h keeps every row the same height even when DiffStats renders
              // nothing (stat-less files), so the list doesn't get uneven spacing.
              className="flex min-h-6 items-center gap-2"
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => expandFile(f.path)}
                    className="text-muted-foreground hover:text-foreground min-w-0 flex-1 truncate text-left font-mono transition-colors hover:underline"
                    data-testid={`changed-files-open-${f.path}`}
                  >
                    {f.path}
                  </button>
                </TooltipTrigger>
                <TooltipContent variant="mono">{f.path}</TooltipContent>
              </Tooltip>
              <DiffStats linesAdded={f.additions ?? 0} linesDeleted={f.deletions ?? 0} />
            </div>
          ))}
          {hiddenCount > 0 && (
            <div className="mt-1 flex">
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setVisibleCount((n) => n + CHANGED_FILES_PAGE_SIZE)}
                data-testid="changed-files-show-more"
              >
                {t('thread.changedFilesShowMore', {
                  count: Math.min(hiddenCount, CHANGED_FILES_PAGE_SIZE),
                  remaining: hiddenCount,
                  defaultValue: 'Show {{count}} more ({{remaining}} remaining)',
                })}
              </Button>
            </div>
          )}
        </EventCardBody>
      )}

      {/* Diff popup — the exact single-file dialog the Edit/Write tool cards open
          (no file explorer sidebar): pass neither `files` nor `onFileSelect`. */}
      <ExpandedDiffDialog
        open={!!expandedFile}
        onOpenChange={(open) => {
          if (!open) setExpandedFile(null);
        }}
        filePath={expandedFile ?? ''}
        oldValue={expandedDiffContent ? parseDiffOld(expandedDiffContent) : ''}
        newValue={expandedDiffContent ? parseDiffNew(expandedDiffContent) : ''}
        loading={loadingDiff === expandedFile}
        diffCache={diffCache}
        onRequestFullDiff={requestFullDiff}
      />
    </EventCard>
  );
}
