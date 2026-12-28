import type { ResultAsync } from 'neverthrow';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { toast } from '@/components/ui/toast';
import { gitCommands } from '@/data/git/commands';

interface BranchActionsOptions {
  hasGitContext: boolean;
  effectiveThreadId: string | undefined;
  projectModeId: string | null;
}

/** Push / pull from the commit graph. Both share one lifecycle: lock, run, toast. */
export function useBranchActions({
  hasGitContext,
  effectiveThreadId,
  projectModeId,
}: BranchActionsOptions) {
  const { t } = useTranslation();
  const view = useMemo(
    () => ({ threadId: effectiveThreadId, projectModeId }),
    [effectiveThreadId, projectModeId],
  );
  const [branchActionInProgress, setBranchActionInProgress] = useState<string | null>(null);

  const runBranchAction = useCallback(
    async (
      key: string,
      run: () => ResultAsync<unknown, { message: string }>,
      successMessage: string,
      failureMessage: (message: string) => string,
    ) => {
      if (!hasGitContext || branchActionInProgress) return;
      setBranchActionInProgress(key);
      const result = await run();
      if (result.isOk()) toast.success(successMessage);
      else toast.error(failureMessage(result.error.message));
      setBranchActionInProgress(null);
    },
    [hasGitContext, branchActionInProgress],
  );

  const pushBranch = useCallback(
    (branch: string) =>
      runBranchAction(
        `push:${branch}`,
        () => gitCommands.pushBranch(view, branch),
        t('history.pushBranchSuccess', { branch, defaultValue: `Pushed ${branch} to origin` }),
        (message) => t('review.pushFailed', { message, defaultValue: `Push failed: ${message}` }),
      ),
    [runBranchAction, view, t],
  );

  const pullCurrentBranch = useCallback(
    (branch: string) =>
      runBranchAction(
        `pull:${branch}`,
        () => gitCommands.pull(view, 'ff-only'),
        t('review.pullSuccess', 'Pulled successfully'),
        (message) => t('review.pullFailed', { message, defaultValue: `Pull failed: ${message}` }),
      ),
    [runBranchAction, view, t],
  );

  return { pushBranch, pullCurrentBranch };
}
