import { useCallback, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { toast } from '@/components/ui/toast';
import { fetchForThread, fetchProjectStatus } from '@/data/git/actions';
import type { GitView } from '@/data/git/ask';
import { gitCommands } from '@/data/git/commands';
import { stashesMayHaveChanged } from '@/data/git/stashes';
import { api } from '@/lib/api';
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

/** Actions whose command reads again what they changed. */
const COMMANDS: ReadonlySet<ConfirmedCommitActionKind> = new Set([
  'cherry-pick',
  'merge-current-into',
  'rebase-current-onto',
  'revert',
]);

interface UseCommitActionsOptions {
  /** Thread context (mutually exclusive with projectModeId). */
  effectiveThreadId?: string;
  /** Project context (mutually exclusive with effectiveThreadId). */
  projectModeId: string | null;
  /** Called after any action completes (success or failure) to reload the log. */
  onAfterAction: () => void;
  /** Called once after a *successful* action — e.g. the detail dialog closes itself. */
  onSuccess?: (kind: ConfirmedCommitActionKind) => void;
}

/**
 * Shared logic for the checkout / revert / hard-reset commit operations, used by
 * both {@link CommitActionsMenu} (graph) and the CommitDetailDialog (history).
 *
 * Owns the confirm-flow state (`pending`) and runs the actual API call + success
 * toast + git-status refresh, so neither surface duplicates the thread-vs-project
 * branching or the post-action bookkeeping. The confirm UI itself lives in the
 * shared {@link CommitActionConfirm} component, driven by the values returned here.
 */
export function useCommitActions({
  effectiveThreadId,
  projectModeId,
  onAfterAction,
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

  const refreshAfterAction = useCallback(() => {
    if (effectiveThreadId) fetchForThread(effectiveThreadId, true);
    else if (projectModeId) fetchProjectStatus(projectModeId, true);
    onAfterAction();
  }, [effectiveThreadId, projectModeId, onAfterAction]);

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
    const run = () => {
      switch (kind) {
        case 'cherry-pick':
          return gitCommands.cherryPick(target, hash);
        case 'merge-current-into':
          return gitCommands.mergeInto(target, hash);
        case 'rebase-current-onto':
          return gitCommands.rebaseOnto(target, hash);
        case 'checkout':
          return effectiveThreadId
            ? api.checkoutCommit(effectiveThreadId, hash)
            : api.projectCheckoutCommit(projectModeId!, hash);
        case 'revert':
          return gitCommands.revertCommit(target, hash);
        case 'reset':
          return effectiveThreadId
            ? api.resetHard(effectiveThreadId, hash)
            : api.projectResetHard(projectModeId!, hash);
        case 'drop-stash':
          // `refs/stash` always names the newest entry, stash@{0}.
          return effectiveThreadId
            ? api.stashDrop(effectiveThreadId, '0')
            : api.projectStashDrop(projectModeId!, '0');
      }
    };
    const result = await run();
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
      if (kind === 'drop-stash') {
        void stashesMayHaveChanged({ threadId: effectiveThreadId, projectModeId });
      }
      onSuccess?.(kind);
    } else {
      toastError(result.error);
    }
    setInProgress(false);
    setPending(null);
    if (!COMMANDS.has(kind)) refreshAfterAction();
  }, [pending, inProgress, effectiveThreadId, projectModeId, onSuccess, refreshAfterAction, t]);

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
