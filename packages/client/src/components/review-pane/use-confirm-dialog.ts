import { useCallback, useState } from 'react';

import type { GitView } from '@/data/git/ask';

import type { ConfirmDialogRequest, ConfirmDialogState } from './ReviewDialogs';

/**
 * The action the review asks the user to confirm. It takes the checkout when it
 * asks: opening another thread meanwhile must not move a discard to its files.
 */
export function useConfirmDialog({ threadId, projectModeId }: GitView) {
  const [confirmDialog, setDialog] = useState<ConfirmDialogState | null>(null);
  const setConfirmDialog = useCallback(
    (dialog: ConfirmDialogRequest | null) =>
      setDialog(dialog && { ...dialog, target: { threadId, projectModeId } }),
    [threadId, projectModeId],
  );
  return { confirmDialog, setConfirmDialog };
}
