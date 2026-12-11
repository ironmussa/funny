import { AlertTriangle, Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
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
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { WorktreeDeleteDialog } from '@/components/WorktreeDeleteDialog';
import { fetchProjectBranches } from '@/data/projects/branches';
import { invalidateProjectWorktreeBranches } from '@/data/projects/worktrees';
import { archiveThread } from '@/data/threads/actions';
import { api } from '@/lib/api';
import type { BranchRemovalFactsDTO } from '@/lib/api/worktrees';
import type { WorktreeCleanupTarget } from '@/lib/branch-cleanup';
import { createClientLogger } from '@/lib/client-logger';
import { toastError } from '@/lib/toast-error';

const log = createClientLogger('commit-graph');

/** One clean-up the user picked in the graph's ⋮ menu, waiting for confirmation. */
export type BranchCleanupRequest =
  | { kind: 'remove-worktree'; target: WorktreeCleanupTarget }
  | { kind: 'archive-thread'; target: WorktreeCleanupTarget }
  | { kind: 'delete-local'; branch: string }
  | { kind: 'delete-remote'; branch: string };

interface Props {
  projectId: string;
  request: BranchCleanupRequest | null;
  onClose: () => void;
  /** Reloads the graph and its checkouts. */
  onDone: () => void;
}

/** The confirmation of the clean-up picked in the graph's ⋮ menu, and running it. */
export function BranchCleanupDialogs({ projectId, request, onClose, onDone }: Props) {
  const [loading, setLoading] = useState(false);
  const run = async (action: () => Promise<boolean>) => {
    setLoading(true);
    // The actions answer failures as `false`; a throw is one too.
    const ok = await action().catch(() => false);
    setLoading(false);
    onClose();
    if (ok) {
      onDone();
      // Branch pickers read the project's branch and worktree listings.
      void fetchProjectBranches(projectId, { force: true });
      void invalidateProjectWorktreeBranches(projectId);
    }
  };
  const shared = { projectId, loading, onClose, run };
  return (
    <>
      <RemoveWorktreeDialog
        {...shared}
        target={request?.kind === 'remove-worktree' ? request.target : null}
      />
      <ArchiveThreadDialog
        {...shared}
        target={request?.kind === 'archive-thread' ? request.target : null}
      />
      <DeleteLocalBranchDialog
        {...shared}
        branch={request?.kind === 'delete-local' ? request.branch : null}
      />
      <DeleteRemoteBranchDialog
        {...shared}
        branch={request?.kind === 'delete-remote' ? request.branch : null}
      />
    </>
  );
}

interface DialogProps {
  projectId: string;
  loading: boolean;
  onClose: () => void;
  run: (action: () => Promise<boolean>) => Promise<void>;
}

function RemoveWorktreeDialog({
  projectId,
  target,
  loading,
  onClose,
  run,
}: DialogProps & { target: WorktreeCleanupTarget | null }) {
  const { t } = useTranslation();
  return (
    <WorktreeDeleteDialog
      open={!!target}
      target={
        target && {
          threadId: '',
          projectId,
          title: target.branch,
          worktreePath: target.worktreePath,
          branchName: target.branch,
        }
      }
      title={t('graph.cleanup.removeWorktreeTitle')}
      description={
        target
          ? t('graph.cleanup.removeWorktreeDesc', {
              branch: target.branch,
              path: target.worktreePath,
            })
          : ''
      }
      loading={loading}
      onCancel={onClose}
      onConfirm={({ deleteBranch }) => {
        if (!target) return;
        void run(async () => {
          const result = await api.removeWorktree(projectId, target.worktreePath, {
            branchName: target.branch,
            deleteBranch,
          });
          if (result.isErr()) {
            toastError(result.error);
            return false;
          }
          toast.success(t('graph.cleanup.worktreeRemoved', { branch: target.branch }));
          return true;
        });
      }}
    />
  );
}

function ArchiveThreadDialog({
  target,
  loading,
  onClose,
  run,
}: DialogProps & { target: WorktreeCleanupTarget | null }) {
  const { t } = useTranslation();
  const thread = target?.thread;
  return (
    <ConfirmDialog
      open={!!thread}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('graph.cleanup.archiveThreadTitle')}
      description={
        target && thread
          ? t('graph.cleanup.archiveThreadDesc', { branch: target.branch, title: thread.title })
          : ''
      }
      warning={t('graph.cleanup.archiveThreadWarning')}
      cancelLabel={t('common.cancel')}
      confirmLabel={t('sidebar.archive')}
      loading={loading}
      onCancel={onClose}
      onConfirm={() => {
        if (!thread) return;
        void run(async () => {
          // The server removes the worktree and branch of an archived thread.
          const result = await archiveThread(thread.id);
          if (result.isErr()) return false;
          toast.success(t('graph.cleanup.threadArchived'));
          return true;
        });
      }}
    />
  );
}

/** The branch's facts while the dialog is open: what deleting it would lose. */
function useBranchFacts(projectId: string, branch: string | null) {
  const [facts, setFacts] = useState<{
    branch: string;
    facts: BranchRemovalFactsDTO | null;
  } | null>(null);
  useEffect(() => {
    if (!branch) return;
    let cancelled = false;
    void api.branchRemovalFacts(projectId, branch).then((result) => {
      if (cancelled) return;
      if (result.isErr()) {
        log.warn('branch removal facts failed', { branch, error: result.error.message });
        toastError(result.error);
      }
      setFacts({ branch, facts: result.isOk() ? result.value : null });
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, branch]);
  return facts && facts.branch === branch ? facts : null;
}

/** What deleting the branch would do: lose nothing, lose N commits, or not possible. */
function BranchFactsNotice({
  branch,
  loaded,
  facts,
}: {
  branch: string;
  loaded: boolean;
  facts: BranchRemovalFactsDTO | null;
}) {
  const { t } = useTranslation();
  if (!loaded) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 py-2 text-xs">
        <Spinner size="sm" />
        {t('graph.cleanup.checking')}
      </div>
    );
  }
  if (!facts) return null;
  if (!facts.exists) {
    return (
      <p className="text-muted-foreground text-xs">
        {t('graph.cleanup.deleteBranchGone', { branch })}
      </p>
    );
  }
  const base = facts.defaultBranch ?? 'origin';
  const warning = facts.checkedOutAt
    ? t('graph.cleanup.deleteBranchCheckedOut', { branch, path: facts.checkedOutAt })
    : facts.unmergedCommits > 0
      ? t('graph.cleanup.deleteBranchUnmerged', { count: facts.unmergedCommits, branch, base })
      : null;
  if (!warning) {
    return (
      <div className="text-status-success flex items-center gap-2 py-1 text-xs">
        <Check className="size-3.5" />
        {t('graph.cleanup.deleteBranchMerged', { branch, base })}
      </div>
    );
  }
  return (
    <Alert variant="warning" data-testid="graph-delete-branch-warning">
      <AlertTriangle className="icon-base" />
      <AlertDescription size="xs" className="min-w-0 break-words">
        {warning}
      </AlertDescription>
    </Alert>
  );
}

function DeleteLocalBranchDialog({
  projectId,
  branch,
  loading,
  onClose,
  run,
}: DialogProps & { branch: string | null }) {
  const { t } = useTranslation();
  const loaded = useBranchFacts(projectId, branch);
  const facts = loaded?.facts ?? null;
  const unmerged = facts?.unmergedCommits ?? 0;
  const blocked = !facts || !facts.exists || !!facts.checkedOutAt;
  return (
    <AlertDialog
      open={!!branch}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent
        className="max-w-sm grid-cols-[minmax(0,1fr)]"
        data-testid="graph-delete-branch-dialog"
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="break-all">
            {t('graph.cleanup.deleteBranchTitle', { branch })}
          </AlertDialogTitle>
          <AlertDialogDescription className="break-words">
            {t('graph.cleanup.deleteBranchDesc', { branch })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <BranchFactsNotice branch={branch ?? ''} loaded={!!loaded} facts={facts} />
        <AlertDialogFooter>
          <AlertDialogCancel
            data-testid="graph-delete-branch-cancel"
            onClick={onClose}
            disabled={loading}
          >
            {t('common.cancel')}
          </AlertDialogCancel>
          <AlertDialogAction
            data-testid="graph-delete-branch-confirm"
            variant="destructive"
            disabled={loading || blocked}
            onClick={() => {
              if (!branch || !facts) return;
              void run(async () => {
                const result = await api.deleteBranch(projectId, branch, 'local', unmerged);
                if (result.isErr()) {
                  toastError(result.error);
                  return false;
                }
                toast.success(t('graph.cleanup.deleted', { branch }));
                return true;
              });
            }}
          >
            {loading && <Spinner />}
            {unmerged > 0
              ? t('graph.cleanup.deleteBranchConfirmUnmerged', { count: unmerged })
              : t('common.delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DeleteRemoteBranchDialog({
  projectId,
  branch,
  loading,
  onClose,
  run,
}: DialogProps & { branch: string | null }) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open={!!branch}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('graph.cleanup.deleteRemoteTitle', { branch })}
      description={t('graph.cleanup.deleteRemoteDesc', { branch })}
      cancelLabel={t('common.cancel')}
      confirmLabel={t('common.delete')}
      loading={loading}
      onCancel={onClose}
      onConfirm={() => {
        if (!branch) return;
        void run(async () => {
          const result = await api.deleteBranch(projectId, branch, 'origin');
          if (result.isErr()) {
            toastError(result.error);
            return false;
          }
          toast.success(t('graph.cleanup.deletedOnOrigin', { branch }));
          return true;
        });
      }}
    />
  );
}
