import { useCallback, useEffect, useState } from 'react';

import { toast } from '@/components/ui/toast';
import { fetchProjectStatus } from '@/data/git-status/actions';
import { invalidateProjectRemoteUrl } from '@/data/projects/remote';
import { useAdjustOnChange } from '@/hooks/use-resettable-state';
import { gitApi } from '@/lib/api/git';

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
  /** Handle successful publish: update cached URL, close dialog, force-refresh status, toast. */
  handlePublishSuccess: (repoUrl: string) => void;
}

/**
 * Owns the publish-to-remote state for ReviewPane: tracks whether a remote
 * is configured (so we can show "Publish" vs "Push") and the dialog open flag.
 *
 * Extracted from ReviewPane.tsx as part of the god-file split — see
 * .claude/plans/reviewpane-split.md.
 */
/** `'exists'` when the branch has a remote, `undefined` when unknown or no project. */
function knownRemoteUrl(
  remoteCheckProjectId: string | null,
  hasRemoteBranch: boolean | undefined,
): 'exists' | undefined {
  return remoteCheckProjectId && hasRemoteBranch ? 'exists' : undefined;
}

export function usePublishState({
  remoteCheckProjectId,
  hasRemoteBranch,
}: UsePublishStateArgs): UsePublishStateResult {
  const [remoteUrl, setRemoteUrl] = useState<string | null | undefined>(() =>
    knownRemoteUrl(remoteCheckProjectId, hasRemoteBranch),
  );
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);

  // What is known without a lookup is set during render when the inputs change
  // (react.dev "adjusting state when a prop changes"); the effect only looks up.
  useAdjustOnChange([remoteCheckProjectId, hasRemoteBranch], () => {
    const known = knownRemoteUrl(remoteCheckProjectId, hasRemoteBranch);
    if (known !== undefined || !remoteCheckProjectId) setRemoteUrl(known);
  });

  useEffect(() => {
    if (!remoteCheckProjectId || hasRemoteBranch) return;
    const controller = new AbortController();
    gitApi.projectGetRemoteUrl(remoteCheckProjectId, controller.signal).then((r) => {
      if (!controller.signal.aborted && r.isOk()) {
        setRemoteUrl(r.value.remoteUrl);
      }
    });
    return () => controller.abort();
  }, [remoteCheckProjectId, hasRemoteBranch]);

  const handlePublishSuccess = useCallback(
    (repoUrl: string) => {
      setRemoteUrl(repoUrl);
      setPublishDialogOpen(false);
      if (remoteCheckProjectId) {
        fetchProjectStatus(remoteCheckProjectId, true);
        void invalidateProjectRemoteUrl(remoteCheckProjectId);
      }
      toast.success('Repository ready');
    },
    [remoteCheckProjectId],
  );

  return { remoteUrl, publishDialogOpen, setPublishDialogOpen, handlePublishSuccess };
}
