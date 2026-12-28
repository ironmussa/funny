import { useCallback, useState } from 'react';

import { toast } from '@/components/ui/toast';
import { useProjectRemoteUrl } from '@/data/projects/hooks';

interface UsePublishStateArgs {
  /** Project id used to look up the remote (project-mode or the thread's project). */
  remoteCheckProjectId: string | null;
  /** When true, we know a remote exists without needing the API call. */
  hasRemoteBranch: boolean | undefined;
}

export interface UsePublishStateResult {
  /**
   * `undefined` = unknown / loading,
   * `null` = no remote configured,
   * `'exists'` = remote branch already exists (skip lookup),
   * `string` = the resolved remote URL.
   */
  remoteUrl: string | null | undefined;
  publishDialogOpen: boolean;
  setPublishDialogOpen: (open: boolean) => void;
  /** The project was published or got a remote: close the dialog and say so. */
  handlePublishSuccess: () => void;
}

/**
 * Owns the publish-to-remote state for ReviewPane: tracks whether a remote
 * is configured (so we can show "Publish" vs "Push") and the dialog open flag.
 *
 * Extracted from ReviewPane.tsx as part of the god-file split — see
 * .claude/plans/reviewpane-split.md.
 */
export function usePublishState({
  remoteCheckProjectId,
  hasRemoteBranch,
}: UsePublishStateArgs): UsePublishStateResult {
  // A branch that has a remote says enough: the project's is not asked for.
  const lookedUp = useProjectRemoteUrl(hasRemoteBranch ? null : remoteCheckProjectId);
  const remoteUrl = remoteCheckProjectId && hasRemoteBranch ? 'exists' : lookedUp;
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);

  const handlePublishSuccess = useCallback(() => {
    setPublishDialogOpen(false);
    toast.success('Repository ready');
  }, []);

  return { remoteUrl, publishDialogOpen, setPublishDialogOpen, handlePublishSuccess };
}
