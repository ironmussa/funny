import type { TFunction } from 'i18next';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { isDivergedBranchesError } from '@/components/pull-strategy-dialog';
import { toast } from '@/components/ui/toast';
import type { GitView } from '@/data/git/ask';
import { gitCommands } from '@/data/git/commands';
import type { PullStrategy } from '@/lib/api/_core';

/**
 * Pull and toast the outcome. When an ff-only pull fails because the branch
 * diverged, returns git's message instead (no toast) so the caller can offer
 * merge/rebase.
 */
async function pullWithFeedback(
  view: GitView,
  strategy: PullStrategy,
  t: TFunction,
): Promise<{ diverged: string } | null> {
  const result = await gitCommands.pull(view, strategy);
  if (result.isErr()) {
    const msg = result.error.message;
    if (strategy === 'ff-only' && isDivergedBranchesError(msg)) return { diverged: msg };
    toast.error(t('review.pullFailed', { message: msg, defaultValue: `Pull failed: ${msg}` }));
  } else {
    toast.success(t('review.pullSuccess', 'Pulled successfully'));
  }
  return null;
}

/** Fetch from origin and toast the outcome. */
async function fetchOriginWithFeedback(view: GitView, t: TFunction): Promise<void> {
  const result = await gitCommands.fetch(view);
  if (result.isErr()) {
    const msg = result.error.message;
    const isAuthError =
      /auth|token|credential|permission|denied|403|fatal:/i.test(msg) ||
      result.error.type === 'INTERNAL';
    toast.error(
      isAuthError
        ? t('review.fetchAuthFailed', {
            defaultValue:
              'Fetch failed: authentication error. Check your GitHub token in Settings > Profile.',
          })
        : t('review.fetchFailed', { message: msg, defaultValue: `Fetch failed: ${msg}` }),
    );
  } else {
    toast.success(t('review.fetchSuccess', 'Fetched from origin'));
  }
}

interface PullStrategyDialogState {
  open: boolean;
  errorMessage: string;
}

interface UseGitRemoteActionsArgs {
  /** The thread's checkout, or the project's folder when there is no thread. */
  view: GitView;
  hasGitContext: boolean;
}

/**
 * Pull / fetch buttons shared by the Changes tab and the History tab: the
 * in-progress flags, the merge-or-rebase dialog a diverged ff-only pull opens,
 * and the three handlers.
 */
export function useGitRemoteActions({ view, hasGitContext }: UseGitRemoteActionsArgs) {
  const { t } = useTranslation();
  const [pullInProgress, setPullInProgress] = useState(false);
  const [fetchInProgress, setFetchInProgress] = useState(false);
  const [pullStrategyDialog, setPullStrategyDialog] = useState<PullStrategyDialogState>({
    open: false,
    errorMessage: '',
  });
  /** The checkout the dialog asks about, whatever the pane shows when it is answered. */
  const divergedRef = useRef(view);

  const runPull = useCallback(
    async (checkout: GitView, strategy: PullStrategy) => {
      const pull = async () => {
        const outcome = await pullWithFeedback(checkout, strategy, t);
        // A diverged ff-only pull offers merge/rebase instead of the raw git hint.
        if (!outcome) return;
        divergedRef.current = checkout;
        setPullStrategyDialog({ open: true, errorMessage: outcome.diverged });
      };
      setPullInProgress(true);
      await pull().finally(() => setPullInProgress(false));
    },
    [t],
  );

  const handlePull = useCallback(async () => {
    if (!hasGitContext || pullInProgress) return;
    await runPull(view, 'ff-only');
  }, [hasGitContext, pullInProgress, runPull, view]);

  const handlePullStrategyChosen = useCallback(
    async (strategy: Exclude<PullStrategy, 'ff-only'>) => {
      setPullStrategyDialog({ open: false, errorMessage: '' });
      if (pullInProgress) return;
      await runPull(divergedRef.current, strategy);
    },
    [pullInProgress, runPull],
  );

  const handleFetchOrigin = useCallback(async () => {
    if (!hasGitContext || fetchInProgress) return;
    setFetchInProgress(true);
    await fetchOriginWithFeedback(view, t);
    setFetchInProgress(false);
  }, [hasGitContext, fetchInProgress, view, t]);

  return {
    pullInProgress,
    fetchInProgress,
    pullStrategyDialog,
    setPullStrategyDialog,
    handlePull,
    handlePullStrategyChosen,
    handleFetchOrigin,
  };
}
