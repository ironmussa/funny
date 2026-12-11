import { AlertTriangle, Check, GitBranch } from 'lucide-react';
import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Spinner } from '@/components/ui/spinner';
import { api } from '@/lib/api';

export interface WorktreeDeleteTarget {
  threadId: string;
  projectId: string;
  title: string;
  worktreePath?: string | null;
  branchName?: string | null;
}

interface WorktreeDeleteDialogProps {
  open: boolean;
  target: WorktreeDeleteTarget | null;
  /** Overrides "Delete thread" for a worktree removed without its thread. */
  title?: string;
  /** Overrides the thread's deletion text. */
  description?: string;
  loading?: boolean;
  onCancel: () => void;
  onConfirm: (options: { deleteBranch: boolean }) => void;
}

interface WorktreeStatus {
  unpushedCommitCount: number;
  dirtyFileCount: number;
  hasRemoteBranch: boolean;
}

export function WorktreeDeleteDialog({ ...props }: WorktreeDeleteDialogProps) {
  const targetKey = `${props.target?.projectId ?? ''}:${props.target?.worktreePath ?? ''}`;
  return <WorktreeDeleteDialogInstance key={props.open ? targetKey : 'closed'} {...props} />;
}

function WorktreeDeleteDialogInstance({
  open,
  target,
  title,
  description,
  loading,
  onCancel,
  onConfirm,
}: WorktreeDeleteDialogProps) {
  const { t } = useTranslation();
  const [deleteBranch, setDeleteBranch] = useState(false);
  const [status, setStatus] = useState<WorktreeStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(() =>
    Boolean(open && target?.worktreePath && target.projectId),
  );

  // Fetch worktree status when dialog opens
  useEffect(() => {
    if (!open || !target?.worktreePath || !target?.projectId) return;

    let cancelled = false;
    api.worktreeStatus(target.projectId, target.worktreePath).then((result) => {
      if (cancelled) return;
      result.match(
        (data) => setStatus(data),
        () => setStatus(null),
      );
      setStatusLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, target?.projectId, target?.worktreePath]);

  const handleConfirm = useCallback(() => {
    onConfirm({ deleteBranch });
  }, [onConfirm, deleteBranch]);

  const truncatedTitle =
    target?.title && target.title.length > 80 ? target.title.slice(0, 80) + '…' : target?.title;

  return (
    <AlertDialog
      open={open}
      onOpenChange={(v) => {
        if (!v) onCancel();
      }}
    >
      <AlertDialogContent className="max-w-sm" data-testid="worktree-delete-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{title ?? t('dialog.deleteThread')}</AlertDialogTitle>
          <AlertDialogDescription className="break-all">
            {description ?? t('dialog.deleteThreadDesc', { title: truncatedTitle })}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {/* Worktree status section */}
        <div className="space-y-2">
          {statusLoading ? (
            <div className="text-muted-foreground flex items-center gap-2 py-2 text-xs">
              <Spinner size="sm" />
              {t('dialog.worktreeStatusLoading')}
            </div>
          ) : status ? (
            <>
              {status.unpushedCommitCount > 0 && (
                <Alert variant="warning">
                  <AlertTriangle className="icon-base" />
                  <AlertDescription size="xs">
                    {t('dialog.unpushedCommitsWarning', {
                      count: status.unpushedCommitCount,
                    })}
                  </AlertDescription>
                </Alert>
              )}
              {status.dirtyFileCount > 0 && (
                <Alert variant="warning">
                  <AlertTriangle className="icon-base" />
                  <AlertDescription size="xs">
                    {t('dialog.dirtyFilesWarning', { count: status.dirtyFileCount })}
                  </AlertDescription>
                </Alert>
              )}
              {status.unpushedCommitCount === 0 && status.dirtyFileCount === 0 && (
                <div className="text-status-success flex items-center gap-2 py-1 text-xs">
                  <Check className="size-3.5" />
                  {t('dialog.noUnpushedCommits')}
                </div>
              )}
            </>
          ) : (
            // Worktree warning fallback (no status fetched — e.g. no worktreePath)
            <Alert variant="warning">
              <AlertTriangle className="icon-base" />
              <AlertDescription size="xs">{t('dialog.worktreeWarning')}</AlertDescription>
            </Alert>
          )}

          {/* Branch cleanup option */}
          {target?.branchName && (
            <label
              className="border-border/50 flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2"
              data-testid="worktree-delete-branch-checkbox"
            >
              <Checkbox
                checked={deleteBranch}
                onCheckedChange={(v) => setDeleteBranch(v === true)}
              />
              <GitBranch className="text-muted-foreground size-3.5" />
              <span className="text-xs">
                {t('dialog.deleteBranchOption', { branch: target.branchName })}
              </span>
            </label>
          )}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel
            data-testid="worktree-delete-cancel"
            onClick={onCancel}
            disabled={loading}
          >
            {t('common.cancel')}
          </AlertDialogCancel>
          <AlertDialogAction
            data-testid="worktree-delete-confirm"
            variant="destructive"
            onClick={handleConfirm}
            disabled={loading}
          >
            {loading && <Spinner />}
            {t('common.delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
