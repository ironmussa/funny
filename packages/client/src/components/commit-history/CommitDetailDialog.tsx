import type { FileDiffSummary, FileStatus } from '@funny/shared';
import { GitBranch, GitCommit, History, RotateCcw, X } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { AuthorBadge } from '@/components/AuthorBadge';
import { CommitActionConfirm } from '@/components/CommitActionConfirm';
import { DiffStats } from '@/components/DiffStats';
import { PRCommitSelect } from '@/components/pull-requests/PRCommitSelect';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useCommitActions } from '@/hooks/use-commit-actions';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { useAdjustOnChange } from '@/hooks/use-resettable-state';
import { api } from '@/lib/api';
import { reflowCommitBody } from '@/lib/commit-body';
import { copyCommitHashToClipboard } from '@/lib/commit-hash-copy';
import { shortTimeAgo } from '@/lib/thread-utils';
import { whilePending, withCleanup } from '@/lib/while-pending';

import { type ActiveDiffView, DiffDetailBody, filterFilesBySearch } from './DiffDetailBody';
import { prFilesToSummaries, useSquashPrCommits } from './use-squash-pr-commits';

interface LogEntry {
  hash: string;
  shortHash: string;
  author: string;
  authorEmail: string;
  authoredAt: number;
  message: string;
  body: string;
  squash?: {
    pullRequest: number;
    title: string;
    commits: string[];
  };
}

interface CommitFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
}

interface Props {
  selectedCommit: LogEntry | undefined;
  selectedHash: string | null;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
  remoteProjectId?: string | null;
  githubAvatarBySha: ReadonlyMap<string, string>;
  onClose: () => void;
  onAfterAction: () => void;
}

interface CommitDetailDataArgs {
  selectedCommit: LogEntry | undefined;
  selectedHash: string | null;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
}

/**
 * What the selection allows: whether there is a git context to read from, if a
 * commit is to be loaded, and the body the commit list already has (shown
 * until the full body loads).
 */
function commitSelection({
  selectedCommit,
  selectedHash,
  effectiveThreadId,
  projectModeId,
}: CommitDetailDataArgs) {
  const hasGitContext = !!(effectiveThreadId || projectModeId);
  const willLoad = !!selectedHash && hasGitContext;
  const initialBody = willLoad ? selectedCommit?.body.trim() || null : null;
  return { hasGitContext, willLoad, initialBody };
}

/** Loaded files / commit body / file search / diff content of the selected commit. */
function useCommitDetailData({
  selectedCommit,
  selectedHash,
  effectiveThreadId,
  projectModeId,
}: CommitDetailDataArgs) {
  const { t } = useTranslation();
  const { hasGitContext, willLoad, initialBody } = commitSelection({
    selectedCommit,
    selectedHash,
    effectiveThreadId,
    projectModeId,
  });
  const [commitFiles, setCommitFiles] = useState<CommitFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(willLoad);
  const [commitBody, setCommitBody] = useState<string | null>(initialBody);
  const [fileSearch, setFileSearch] = useState('');
  const [fileSearchCaseSensitive, setFileSearchCaseSensitive] = useState(false);
  const [expandedFile, setExpandedFile] = useState<string | null>(null);
  const [diffContent, setDiffContent] = useState<string | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  // A new selection resets what the previous one loaded during render (React's
  // "adjusting state when a prop changes"); the effect below only fetches.
  useAdjustOnChange(
    [selectedHash, selectedCommit?.body, hasGitContext, effectiveThreadId, projectModeId, t],
    () => {
      setFilesLoading(willLoad);
      if (!willLoad) setCommitFiles([]);
      setCommitBody(initialBody);
      setFileSearch('');
    },
  );

  // Load commit files + body when selection changes
  // Async writes are owned by this selection and ignored after cleanup flips cancelled.
  // react-doctor-disable-next-line react-doctor/no-set-state-after-await-in-effect
  useEffect(() => {
    if (!selectedHash || !hasGitContext) return;
    let cancelled = false;
    (async () => {
      return withCleanup(
        async () => {
          const [filesResult, bodyResult] = await Promise.all([
            effectiveThreadId
              ? api.getCommitFiles(effectiveThreadId, selectedHash)
              : api.projectCommitFiles(projectModeId!, selectedHash),
            effectiveThreadId
              ? api.getCommitBody(effectiveThreadId, selectedHash)
              : api.projectCommitBody(projectModeId!, selectedHash),
          ]);
          if (cancelled) return;
          if (filesResult.isOk()) {
            setCommitFiles(filesResult.value.files);
            if (filesResult.value.files.length > 0) {
              const firstPath = filesResult.value.files[0].path;
              setExpandedFile(firstPath);
              setDiffLoading(true);
              setDiffContent(null);
              await withCleanup(
                async () => {
                  const diffResult = effectiveThreadId
                    ? await api.getCommitFileDiff(effectiveThreadId, selectedHash, firstPath)
                    : await api.projectCommitFileDiff(projectModeId!, selectedHash, firstPath);
                  if (!cancelled && diffResult.isOk()) setDiffContent(diffResult.value.diff);
                },
                () => {
                  // The nested request clears its flag once settled, and only while this selection owns it.
                  // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally
                  if (!cancelled) setDiffLoading(false);
                },
              );
            }
          } else {
            toast.error(
              t('review.logFailed', {
                message: filesResult.error.message,
                defaultValue: `Failed to load commit files: ${filesResult.error.message}`,
              }),
            );
            setCommitFiles([]);
          }
          if (bodyResult.isOk() && bodyResult.value.body) setCommitBody(bodyResult.value.body);
        },
        () => {
          if (!cancelled) setFilesLoading(false);
        },
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedHash, selectedCommit?.body, hasGitContext, effectiveThreadId, projectModeId, t]);

  const handleFileClick = useCallback(
    async (filePath: string) => {
      if (!selectedHash || !hasGitContext) return;
      setExpandedFile(filePath);
      return whilePending(setDiffLoading, async () => {
        setDiffContent(null);
        const result = effectiveThreadId
          ? await api.getCommitFileDiff(effectiveThreadId, selectedHash, filePath)
          : await api.projectCommitFileDiff(projectModeId!, selectedHash, filePath);
        if (result.isOk()) setDiffContent(result.value.diff);
        else toast.error(`Failed to load diff: ${result.error.message}`);
      });
    },
    [selectedHash, hasGitContext, effectiveThreadId, projectModeId],
  );

  const treeFiles = useMemo<FileDiffSummary[]>(() => {
    const all = commitFiles.map((f) => ({
      path: f.path,
      // SAFETY: the runner sends CommitFileEntry statuses (added, modified, deleted, renamed,
      // copied); with copied mapped to renamed, each is a FileStatus.
      status: (f.status === 'copied' ? 'renamed' : f.status) as FileStatus,
      staged: false,
      additions: f.additions,
      deletions: f.deletions,
    }));
    if (!fileSearch.trim()) return all;
    if (fileSearchCaseSensitive) return all.filter((f) => f.path.includes(fileSearch));
    const q = fileSearch.toLowerCase();
    return all.filter((f) => f.path.toLowerCase().includes(q));
  }, [commitFiles, fileSearch, fileSearchCaseSensitive]);

  const historyDiffCache = useMemo(() => {
    const m = new Map<string, string>();
    if (expandedFile && diffContent) m.set(expandedFile, diffContent);
    return m;
  }, [expandedFile, diffContent]);

  const resetDiff = () => {
    setExpandedFile(null);
    setDiffContent(null);
  };

  return {
    commitFiles,
    filesLoading,
    commitBody,
    fileSearch,
    setFileSearch,
    fileSearchCaseSensitive,
    setFileSearchCaseSensitive,
    expandedFile,
    diffContent,
    diffLoading,
    handleFileClick,
    treeFiles,
    historyDiffCache,
    resetDiff,
  };
}

type CommitActions = ReturnType<typeof useCommitActions>;
type HeaderActionKind = 'checkout' | 'revert' | 'reset';

interface CommitActionButtonProps {
  kind: HeaderActionKind;
  actions: CommitActions;
  selectedHash: string | null;
  variant: 'ghost' | 'ghost-destructive';
  icon: ReactNode;
  label: string;
  tooltip: string;
  testId: string;
}

function CommitActionButton({
  kind,
  actions,
  selectedHash,
  variant,
  icon,
  label,
  tooltip,
  testId,
}: CommitActionButtonProps) {
  const { pending, inProgress, request } = actions;
  const busy = inProgress && pending?.kind === kind;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={variant}
          size="xs"
          onClick={() => selectedHash && request(kind, selectedHash)}
          disabled={inProgress}
          data-testid={testId}
        >
          {busy ? <Spinner /> : icon}
          {label}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{tooltip}</TooltipContent>
    </Tooltip>
  );
}

interface CommitMetaRowProps {
  selectedCommit: LogEntry;
  selectedHash: string | null;
  fileCount: number;
  githubAvatarBySha: ReadonlyMap<string, string>;
  actions: CommitActions;
  onClose: () => void;
}

function CommitMetaRow({
  selectedCommit,
  selectedHash,
  fileCount,
  githubAvatarBySha,
  actions,
  onClose,
}: CommitMetaRowProps) {
  const { t } = useTranslation();
  const now = useMinuteTick();

  const handleCopyCommitHash = useCallback(() => {
    void copyCommitHashToClipboard(selectedCommit).then(
      (shortHash) =>
        toast.success(
          t('history.hashCopied', {
            hash: shortHash,
            defaultValue: `Copied ${shortHash}`,
          }),
        ),
      () => toast.error(t('history.hashCopyFailed', 'Failed to copy hash')),
    );
  }, [selectedCommit, t]);

  return (
    <div className="text-muted-foreground text-compact flex items-center gap-1.5 pt-1">
      <GitCommit className="icon-xs shrink-0" />
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={handleCopyCommitHash}
            className="text-primary shrink-0 cursor-pointer border-0 bg-transparent p-0 font-mono hover:underline"
            data-testid={`commit-detail-hash-${selectedCommit.shortHash}`}
          >
            <code>{selectedCommit.shortHash}</code>
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{t('history.copyHash', 'Click to copy hash')}</TooltipContent>
      </Tooltip>
      <AuthorBadge
        name={selectedCommit.author}
        email={selectedCommit.authorEmail}
        avatarUrl={githubAvatarBySha.get(selectedCommit.hash)}
        size="sm"
      />
      <span className="shrink-0">{shortTimeAgo(selectedCommit.authoredAt, now)}</span>
      <span className="text-muted-foreground shrink-0">
        &middot; {fileCount} file{fileCount !== 1 ? 's' : ''}
      </span>
      <div className="ml-auto flex items-center gap-1">
        <CommitActionButton
          kind="checkout"
          actions={actions}
          selectedHash={selectedHash}
          variant="ghost"
          icon={<GitBranch />}
          label={t('history.checkout', 'Checkout')}
          tooltip={t('history.checkoutTooltip', 'Checkout this commit (detached HEAD)')}
          testId="commit-checkout-btn"
        />
        <CommitActionButton
          kind="revert"
          actions={actions}
          selectedHash={selectedHash}
          variant="ghost"
          icon={<RotateCcw />}
          label={t('history.revert', 'Revert')}
          tooltip={t('history.revertTooltip', 'Undo this commit with a new commit')}
          testId="commit-revert-btn"
        />
        <CommitActionButton
          kind="reset"
          actions={actions}
          selectedHash={selectedHash}
          variant="ghost-destructive"
          icon={<History />}
          label={t('history.reset', 'Reset')}
          tooltip={t('history.resetTooltip', 'Hard reset branch to this commit')}
          testId="commit-reset-btn"
        />
        <div className="bg-border mx-1 h-4 w-px" />
        <Button
          variant="muted"
          size="icon-xs"
          onClick={onClose}
          className="shrink-0"
          data-testid="commit-detail-close"
        >
          <X className="icon-xs" />
        </Button>
      </div>
    </div>
  );
}

interface CommitDetailHeaderProps extends Omit<CommitMetaRowProps, 'selectedCommit'> {
  selectedCommit: LogEntry | undefined;
  commitBody: string | null;
}

function CommitDetailHeader({ selectedCommit, commitBody, ...rowProps }: CommitDetailHeaderProps) {
  return (
    <div className="border-border shrink-0 border-b px-4 py-3">
      <div className="flex items-start justify-between gap-2">
        <DialogTitle size="sm" leading="tight">
          {selectedCommit?.message ?? 'Commit details'}
        </DialogTitle>
        <Button
          variant="muted"
          size="icon-xs"
          onClick={rowProps.onClose}
          className="sr-only shrink-0"
          data-testid="commit-detail-close"
        >
          <X className="icon-xs" />
        </Button>
      </div>
      <DialogDescription className="sr-only">
        Commit detail with file changes and diffs
      </DialogDescription>
      {selectedCommit && <CommitMetaRow selectedCommit={selectedCommit} {...rowProps} />}
      {commitBody && (
        <ScrollArea className="mt-2 max-h-40">
          <p className="text-muted-foreground max-w-[80ch] text-sm leading-relaxed whitespace-pre-wrap">
            {reflowCommitBody(commitBody)}
          </p>
        </ScrollArea>
      )}
    </div>
  );
}

type SquashPrCommits = ReturnType<typeof useSquashPrCommits>;

function sumFileStats(files: ReadonlyArray<{ additions: number; deletions: number }>) {
  let additions = 0;
  let deletions = 0;
  for (const f of files) {
    additions += f.additions;
    deletions += f.deletions;
  }
  return { additions, deletions, fileCount: files.length };
}

function useActiveCommitView(
  data: ReturnType<typeof useCommitDetailData>,
  squash: SquashPrCommits,
) {
  const prTreeFiles = useMemo(() => {
    if (!squash.isViewingPrCommit || !squash.prCommitFiles) return [];
    return filterFilesBySearch(
      prFilesToSummaries(squash.prCommitFiles),
      data.fileSearch,
      data.fileSearchCaseSensitive,
    );
  }, [
    squash.isViewingPrCommit,
    squash.prCommitFiles,
    data.fileSearch,
    data.fileSearchCaseSensitive,
  ]);

  const activeStats = useMemo(
    () => sumFileStats(squash.isViewingPrCommit ? (squash.prCommitFiles ?? []) : data.commitFiles),
    [squash.isViewingPrCommit, squash.prCommitFiles, data.commitFiles],
  );

  const activeCommitBody = useMemo(() => {
    if (!squash.isViewingPrCommit) return data.commitBody;
    return squash.prCommits.find((c) => c.sha === squash.selectedPrCommit)?.message ?? null;
  }, [squash.isViewingPrCommit, squash.prCommits, squash.selectedPrCommit, data.commitBody]);

  const sharedSearch = {
    fileSearch: data.fileSearch,
    setFileSearch: data.setFileSearch,
    fileSearchCaseSensitive: data.fileSearchCaseSensitive,
    setFileSearchCaseSensitive: data.setFileSearchCaseSensitive,
  };

  const activeView: ActiveDiffView = squash.isViewingPrCommit
    ? {
        ...sharedSearch,
        totalFiles: squash.prCommitFiles?.length ?? 0,
        treeFiles: prTreeFiles,
        expandedFile: squash.selectedPrFile,
        diffContent: squash.selectedPrFile
          ? (squash.prDiffCache.get(squash.selectedPrFile) ?? null)
          : null,
        diffLoading: false,
        handleFileClick: squash.setSelectedPrFile,
        diffCache: squash.prDiffCache,
      }
    : {
        ...sharedSearch,
        totalFiles: data.commitFiles.length,
        treeFiles: data.treeFiles,
        expandedFile: data.expandedFile,
        diffContent: data.diffContent,
        diffLoading: data.diffLoading,
        handleFileClick: data.handleFileClick,
        diffCache: data.historyDiffCache,
      };

  const isLoadingFiles = squash.isViewingPrCommit ? squash.prCommitFilesLoading : data.filesLoading;
  return { activeView, activeStats, activeCommitBody, isLoadingFiles };
}

/**
 * Modal that opens when the user clicks a commit row: shows commit metadata,
 * a filtered file tree on the left, the diff for the selected file on the
 * right, plus checkout/revert/reset actions (each gated by a ConfirmDialog).
 * For GitHub squash-merge commits, also shows a commits dropdown to inspect
 * individual PR commits.
 */
export function CommitDetailDialog({
  selectedCommit,
  selectedHash,
  effectiveThreadId,
  projectModeId,
  remoteProjectId,
  githubAvatarBySha,
  onClose,
  onAfterAction,
}: Props) {
  const data = useCommitDetailData({
    selectedCommit,
    selectedHash,
    effectiveThreadId,
    projectModeId,
  });
  const squash = useSquashPrCommits({
    selectedHash,
    prNumber: selectedCommit?.squash?.pullRequest ?? null,
    projectId: remoteProjectId ?? projectModeId ?? null,
  });
  const { activeView, activeStats, activeCommitBody, isLoadingFiles } = useActiveCommitView(
    data,
    squash,
  );

  // Shared checkout / revert / hard-reset logic (also used by the graph context
  // menu). Closes the dialog on success; the confirm UI is <CommitActionConfirm>.
  const actions = useCommitActions({
    effectiveThreadId,
    projectModeId,
    onAfterAction,
    onSuccess: onClose,
  });

  const handleClose = () => {
    onClose();
    data.resetDiff();
  };

  return (
    <>
      <Dialog
        open={!!selectedHash}
        onOpenChange={(open) => {
          if (!open) handleClose();
        }}
      >
        <DialogContent
          flush
          className="flex h-[85vh] max-w-[90vw] flex-col"
          data-testid="commit-detail-dialog"
        >
          <CommitDetailHeader
            selectedCommit={selectedCommit}
            selectedHash={selectedHash}
            commitBody={activeCommitBody}
            fileCount={activeStats.fileCount}
            githubAvatarBySha={githubAvatarBySha}
            actions={actions}
            onClose={handleClose}
          />
          {squash.showCommitSelect && (
            <div
              className="border-border flex shrink-0 items-center gap-2 border-b px-4 py-2"
              data-testid="commit-detail-squash-bar"
            >
              <PRCommitSelect
                commits={squash.prCommits}
                value={squash.selectedPrCommit}
                onValueChange={squash.setSelectedPrCommit}
                loading={squash.prCommitsLoading}
                testIdPrefix="commit-detail-commit"
              />
              <DiffStats
                linesAdded={activeStats.additions}
                linesDeleted={activeStats.deletions}
                dirtyFileCount={activeStats.fileCount}
                variant="pr"
                tooltips
              />
            </div>
          )}
          <DiffDetailBody loading={isLoadingFiles} view={activeView} testIdPrefix="commit-detail" />
        </DialogContent>
      </Dialog>

      <CommitActionConfirm
        pending={actions.pending}
        onConfirm={actions.confirm}
        onCancel={actions.cancel}
      />
    </>
  );
}
