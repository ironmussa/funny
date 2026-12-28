import type { FileDiffSummary } from '@funny/shared';
import { filterByPath } from '@funny/shared/file-filter';
import { FileDiff, GitBranch, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { DiffStats } from '@/components/DiffStats';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui/toast';
import { useAdjustOnChange } from '@/hooks/use-resettable-state';
import { api } from '@/lib/api';
import type { BranchUncommittedStatsDTO } from '@/lib/api/git';
import { whilePending, withCleanup } from '@/lib/while-pending';
import { useUIStore } from '@/stores/ui-store';

import { type ActiveDiffView, DiffDetailBody } from './DiffDetailBody';

interface Props {
  stats: BranchUncommittedStatsDTO | null;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  onClose: () => void;
}

/** The last folder of a path, either separator. */
function folderName(path: string): string {
  return path.split(/[\\/]/).findLast(Boolean) ?? path;
}

function fetchBranchFiles(
  effectiveThreadId: string | undefined,
  projectModeId: string | null,
  branch: string,
  isCurrent: boolean,
  signal: AbortSignal,
) {
  if (isCurrent) {
    return effectiveThreadId
      ? api.getDiffSummary(effectiveThreadId, undefined, undefined, signal)
      : api.projectDiffSummary(projectModeId!, undefined, undefined, signal);
  }
  return effectiveThreadId
    ? api.getBranchUncommittedFiles(effectiveThreadId, branch, signal)
    : api.projectBranchUncommittedFiles(projectModeId!, branch, signal);
}

function fetchBranchFileDiff(
  effectiveThreadId: string | undefined,
  projectModeId: string | null,
  branch: string,
  isCurrent: boolean,
  filePath: string,
  staged: boolean,
  signal?: AbortSignal,
) {
  if (isCurrent) {
    return effectiveThreadId
      ? api.getFileDiff(effectiveThreadId, filePath, staged, signal)
      : api.projectFileDiff(projectModeId!, filePath, staged, signal);
  }
  return effectiveThreadId
    ? api.getBranchUncommittedFileDiff(effectiveThreadId, branch, filePath, staged, signal)
    : api.projectBranchUncommittedFileDiff(projectModeId!, branch, filePath, staged, signal);
}

function useBranchUncommittedData({
  branch,
  isCurrent,
  effectiveThreadId,
  projectModeId,
}: {
  branch: string | null;
  isCurrent: boolean;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
}) {
  const { t } = useTranslation();
  const hasGitContext = !!(effectiveThreadId || projectModeId);
  const willLoad = !!branch && hasGitContext;

  const [files, setFiles] = useState<FileDiffSummary[]>([]);
  const [filesLoading, setFilesLoading] = useState(willLoad);
  const [fileSearch, setFileSearch] = useState('');
  const [fileSearchCaseSensitive, setFileSearchCaseSensitive] = useState(false);
  const [expandedFile, setExpandedFile] = useState<string | null>(null);
  const [diffContent, setDiffContent] = useState<string | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  useAdjustOnChange([branch, isCurrent, hasGitContext, effectiveThreadId, projectModeId], () => {
    setFilesLoading(willLoad);
    setFiles([]);
    setFileSearch('');
    setExpandedFile(null);
    setDiffContent(null);
    setDiffLoading(false);
  });

  // Async writes are owned by this selection and ignored after cleanup aborts.
  // react-doctor-disable-next-line react-doctor/no-set-state-after-await-in-effect
  useEffect(() => {
    if (!branch || !hasGitContext) return;
    const controller = new AbortController();
    (async () => {
      return withCleanup(
        async () => {
          const filesResult = await fetchBranchFiles(
            effectiveThreadId,
            projectModeId,
            branch,
            isCurrent,
            controller.signal,
          );
          if (controller.signal.aborted) return;
          if (filesResult.isErr()) {
            if (filesResult.error.message !== 'Request aborted') {
              toast.error(
                t('review.diffFailed', {
                  message: filesResult.error.message,
                  defaultValue: `Failed to load uncommitted files: ${filesResult.error.message}`,
                }),
              );
            }
            setFiles([]);
            return;
          }
          const loadedFiles = filesResult.value.files;
          setFiles(loadedFiles);
          if (loadedFiles.length === 0) return;
          const first = loadedFiles[0];
          setExpandedFile(first.path);
          setDiffLoading(true);
          setDiffContent(null);
          await withCleanup(
            async () => {
              const diffResult = await fetchBranchFileDiff(
                effectiveThreadId,
                projectModeId,
                branch,
                isCurrent,
                first.path,
                first.staged,
                controller.signal,
              );
              if (!controller.signal.aborted && diffResult.isOk()) {
                setDiffContent(diffResult.value.diff);
              }
            },
            () => {
              // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally
              if (!controller.signal.aborted) setDiffLoading(false);
            },
          );
        },
        () => {
          if (!controller.signal.aborted) setFilesLoading(false);
        },
      );
    })();
    return () => controller.abort();
  }, [branch, isCurrent, hasGitContext, effectiveThreadId, projectModeId, t]);

  const handleFileClick = useCallback(
    async (filePath: string) => {
      if (!branch || !hasGitContext) return;
      const entry = files.find((f) => f.path === filePath);
      const staged = entry?.staged ?? false;
      setExpandedFile(filePath);
      return whilePending(setDiffLoading, async () => {
        setDiffContent(null);
        const result = await fetchBranchFileDiff(
          effectiveThreadId,
          projectModeId,
          branch,
          isCurrent,
          filePath,
          staged,
        );
        if (result.isOk()) setDiffContent(result.value.diff);
        else toast.error(`Failed to load diff: ${result.error.message}`);
      });
    },
    [branch, isCurrent, hasGitContext, effectiveThreadId, projectModeId, files],
  );

  const treeFiles = useMemo(
    () => filterByPath(files, fileSearch, fileSearchCaseSensitive, (f) => f.path),
    [files, fileSearch, fileSearchCaseSensitive],
  );

  const diffCache = useMemo(() => {
    const map = new Map<string, string>();
    if (expandedFile && diffContent) map.set(expandedFile, diffContent);
    return map;
  }, [expandedFile, diffContent]);

  const view: ActiveDiffView = {
    totalFiles: files.length,
    treeFiles,
    fileSearch,
    setFileSearch,
    fileSearchCaseSensitive,
    setFileSearchCaseSensitive,
    expandedFile,
    diffContent,
    diffLoading,
    handleFileClick,
    diffCache,
  };

  return { files, filesLoading, view };
}

function summarizeTotals(
  files: readonly FileDiffSummary[],
  fallback: BranchUncommittedStatsDTO | null,
  loaded: boolean,
) {
  if (!loaded && fallback) {
    return {
      fileCount: fallback.filesChanged,
      additions: fallback.linesAdded,
      deletions: fallback.linesDeleted,
    };
  }
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions ?? 0;
    deletions += file.deletions ?? 0;
  }
  return { fileCount: files.length, additions, deletions };
}

/**
 * Modal that opens when the user clicks a branch's uncommitted diff stats pill
 * in the History graph: shows the branch and checkout location, a searchable
 * file tree on the left, and the selected file's added/removed lines on the
 * right — matching {@link CommitDetailDialog} without commit-only metadata or
 * history-mutating actions.
 */
export function BranchUncommittedDialog({
  stats,
  effectiveThreadId,
  projectModeId,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const setReviewSubTab = useUIStore((s) => s.setReviewSubTab);
  const { files, filesLoading, view } = useBranchUncommittedData({
    branch: stats?.branch ?? null,
    isCurrent: stats?.isCurrent ?? false,
    effectiveThreadId,
    projectModeId,
  });

  const totals = useMemo(
    () => summarizeTotals(files, stats, !filesLoading),
    [files, stats, filesLoading],
  );

  const where = stats
    ? stats.isCurrent
      ? t('graph.thisCheckout', 'this checkout')
      : folderName(stats.worktreePath)
    : '';

  const handleOpenChanges = () => {
    setReviewSubTab('changes');
    onClose();
  };

  return (
    <Dialog
      open={!!stats}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        flush
        className="flex h-[85vh] max-w-[90vw] flex-col"
        data-testid="branch-uncommitted-dialog"
      >
        <div className="border-border shrink-0 border-b px-4 py-3">
          <div className="flex items-start justify-between gap-2">
            <DialogTitle size="sm" leading="tight">
              {t('graph.uncommittedChangesTitle', 'Uncommitted changes')}
            </DialogTitle>
          </div>
          <DialogDescription className="sr-only">
            {t('graph.uncommittedChangesDesc', 'Uncommitted files and diffs for this branch')}
          </DialogDescription>
          {stats && (
            <div className="text-muted-foreground text-compact flex items-center gap-1.5 pt-1">
              <GitBranch className="icon-xs shrink-0" />
              <code className="text-foreground shrink-0 font-mono">{stats.branch}</code>
              <span className="shrink-0">&middot; {where}</span>
              <span className="shrink-0">&middot;</span>
              <DiffStats
                linesAdded={totals.additions}
                linesDeleted={totals.deletions}
                dirtyFileCount={totals.fileCount}
                variant="pr"
                tooltips
              />
              <div className="ml-auto flex items-center gap-1">
                {stats.isCurrent && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={handleOpenChanges}
                    data-testid="branch-uncommitted-open-changes"
                  >
                    <FileDiff />
                    {t('graph.openInChanges', 'Open in Changes')}
                  </Button>
                )}
                <Button
                  variant="muted"
                  size="icon-xs"
                  onClick={onClose}
                  className="shrink-0"
                  data-testid="branch-uncommitted-close"
                >
                  <X className="icon-xs" />
                </Button>
              </div>
            </div>
          )}
        </div>

        <DiffDetailBody
          loading={filesLoading}
          view={view}
          testIdPrefix="branch-uncommitted"
          emptyFilesLabel={t('graph.noUncommittedFiles', 'No uncommitted changes')}
        />
      </DialogContent>
    </Dialog>
  );
}
