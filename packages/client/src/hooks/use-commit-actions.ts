import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { toast } from '@/components/ui/toast';
import type { GitView } from '@/data/git/ask';
import { gitCommands } from '@/data/git/commands';
import { toastError } from '@/lib/toast-error';

/** Commit operations offered from the graph context menu + detail dialog that
 * run behind a confirmation dialog (they mutate the working branch / history). */
export type CommitActionKind = 'checkout' | 'revert' | 'reset' | 'cherry-pick';
export type BranchCommitActionKind = 'merge-current-into' | 'rebase-current-onto';
/** Drop the newest stash entry (`refs/stash`, i.e. `stash@{0}`), offered on its graph row. */
export type StashCommitActionKind = 'drop-stash';
export type ConfirmedCommitActionKind =
  | CommitActionKind
  | BranchCommitActionKind
  | StashCommitActionKind;

export interface PendingCommitAction {
  kind: ConfirmedCommitActionKind;
  /** Commit hash for commit and stash actions; target branch for branch actions. */
  hash: string;
  /** The checkout the user confirms it for, whatever is open when they do. */
  target: GitView;
}

const RUN: Record<
  ConfirmedCommitActionKind,
  (target: GitView, hash: string) => ResultAsync<unknown, DomainError>
> = {
  checkout: gitCommands.checkoutCommit,
  revert: gitCommands.revertCommit,
  reset: gitCommands.resetHard,
  'cherry-pick': gitCommands.cherryPick,
  'merge-current-into': gitCommands.mergeInto,
  'rebase-current-onto': gitCommands.rebaseOnto,
  // `refs/stash` always names the newest entry, stash@{0}.
  'drop-stash': (target) => gitCommands.stashDrop(target, '0'),
};

interface UseCommitActionsOptions {
  /** Thread context (mutually exclusive with projectModeId). */
  effectiveThreadId?: string;
  /** Project context (mutually exclusive with effectiveThreadId). */
  projectModeId: string | null;
  /** Called once after a *successful* action — e.g. the detail dialog closes itself. */
  onSuccess?: (kind: ConfirmedCommitActionKind) => void;
}

/**
 * Shared logic for the checkout / revert / hard-reset commit operations, used by
 * both {@link CommitActionsMenu} (graph) and the CommitDetailDialog (history).
 *
 * Owns the confirm-flow state (`pending`) and runs the command + success toast;
 * the command brings every view of what it changed up to date. The confirm UI itself lives in the
 * shared {@link CommitActionConfirm} component, driven by the values returned here.
 */
export function useCommitActions({
  effectiveThreadId,
  projectModeId,
  onSuccess,
}: UseCommitActionsOptions) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<PendingCommitAction | null>(null);
  // A second click on the same confirmation, before the dialog is gone, does nothing.
  const confirmedRef = useRef<PendingCommitAction | null>(null);
  const [inProgress, setInProgress] = useState(false);
  const hasGitContext = !!(effectiveThreadId || projectModeId);
  const view = useMemo(
    () => ({ threadId: effectiveThreadId, projectModeId }),
    [effectiveThreadId, projectModeId],
  );

  /** Open the confirm dialog for a given action + commit. No-op without git context. */
  const request = useCallback(
    (kind: ConfirmedCommitActionKind, hash: string) => {
      if (hasGitContext) setPending({ kind, hash, target: view });
    },
    [hasGitContext, view],
  );

  const cancel = useCallback(() => setPending(null), []);

  /** Run the currently-pending action (called by the confirm dialog). */
  const confirm = useCallback(async () => {
    if (!pending || inProgress || confirmedRef.current === pending) return;
    confirmedRef.current = pending;
    const { kind, hash, target } = pending;
    setInProgress(true);
    const result = await RUN[kind](target, hash);
    if (result.isOk()) {
      const successMsg: Record<ConfirmedCommitActionKind, string> = {
        checkout: t('history.checkoutSuccess', 'Switched to commit (detached HEAD)'),
        revert: t('history.revertSuccess', 'Commit reverted successfully'),
        reset: t('history.resetSuccess', 'Branch reset to this commit'),
        'cherry-pick': t('history.cherryPickSuccess', 'Commit cherry-picked onto current branch'),
        'merge-current-into': t('history.mergeCurrentIntoSuccess', {
          branch: hash,
          defaultValue: `Merged current branch into ${hash}`,
        }),
        'rebase-current-onto': t('history.rebaseCurrentOntoSuccess', {
          branch: hash,
          defaultValue: `Rebased current branch onto ${hash}`,
        }),
        'drop-stash': t('history.dropStashSuccess', 'Stash discarded'),
      };
      toast.success(successMsg[kind]);
      onSuccess?.(kind);
    } else {
      toastError(result.error);
    }
    setInProgress(false);
    setPending(null);
  }, [pending, inProgress, onSuccess, t]);

  /**
   * Push a specific local branch to origin. Runs immediately (no confirm) —
   * pushing matches the confirm-free push affordances elsewhere in the app, and
   * the branch name is the local-only ref decorating the selected commit.
   */
  const pushBranch = useCallback(
    async (branch: string) => {
      if (!hasGitContext || inProgress) return;
      setInProgress(true);
      const result = await gitCommands.pushBranch(view, branch);
      if (result.isOk()) {
        toast.success(
          t('history.pushBranchSuccess', {
            branch,
            defaultValue: `Pushed ${branch} to origin`,
          }),
        );
      } else {
        toastError(result.error);
      }
      setInProgress(false);
    },
    [hasGitContext, inProgress, view, t],
  );

  /** Create a new branch at `startPoint` and switch to it. Runs immediately. */
  const createBranch = useCallback(
    async (name: string, startPoint: string) => {
      if (!hasGitContext || inProgress) return;
      setInProgress(true);
      const result = await gitCommands.createBranch(view, name, startPoint);
      if (result.isOk()) {
        toast.success(
          t('history.createBranchSuccess', {
            branch: name,
            defaultValue: `Created and switched to ${name}`,
          }),
        );
      } else {
        toastError(result.error);
      }
      setInProgress(false);
    },
    [hasGitContext, inProgress, view, t],
  );

  return {
    pending,
    inProgress,
    hasGitContext,
    request,
    cancel,
    confirm,
    pushBranch,
    createBranch,
  };
}
