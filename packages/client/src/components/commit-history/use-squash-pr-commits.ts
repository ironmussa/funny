import type { FileDiffSummary, FileStatus, PRCommit, PRFile } from '@funny/shared';
import { useEffect, useMemo, useState } from 'react';

import { useAdjustOnChange } from '@/hooks/use-resettable-state';
import { api } from '@/lib/api';
import { withCleanup } from '@/lib/while-pending';

function toFileStatus(status: PRFile['status']): FileStatus {
  if (status === 'removed') return 'deleted';
  if (status === 'renamed' || status === 'copied') return 'renamed';
  if (status === 'added') return 'added';
  return 'modified';
}

export function prFilesToSummaries(files: PRFile[]): FileDiffSummary[] {
  return files.map((f) => ({
    path: f.filename,
    status: toFileStatus(f.status),
    staged: false,
    additions: f.additions,
    deletions: f.deletions,
  }));
}

interface UseSquashPrCommitsArgs {
  selectedHash: string | null;
  prNumber: number | null;
  projectId: string | null;
}

/**
 * Loads the GitHub PR commits for a squash-merged commit and, when the user
 * picks one commit from the dropdown, loads that commit's files and patches.
 */
export function useSquashPrCommits({ selectedHash, prNumber, projectId }: UseSquashPrCommitsArgs) {
  const canLoad = !!(selectedHash && prNumber && projectId);
  const [prCommits, setPrCommits] = useState<PRCommit[]>([]);
  const [prCommitsLoading, setPrCommitsLoading] = useState(canLoad);
  const [selectedPrCommit, setSelectedPrCommit] = useState<string>('all');
  const [prCommitFiles, setPrCommitFiles] = useState<PRFile[] | null>(null);
  const [prCommitFilesLoading, setPrCommitFilesLoading] = useState(false);
  const [selectedPrFile, setSelectedPrFile] = useState<string | null>(null);

  useAdjustOnChange([selectedHash, prNumber, projectId], () => {
    setPrCommits([]);
    setPrCommitsLoading(canLoad);
    setSelectedPrCommit('all');
    setPrCommitFiles(null);
    setPrCommitFilesLoading(false);
    setSelectedPrFile(null);
  });

  useAdjustOnChange([selectedPrCommit], () => {
    if (selectedPrCommit === 'all') {
      setPrCommitFiles(null);
      setPrCommitFilesLoading(false);
      setSelectedPrFile(null);
    } else {
      setPrCommitFiles(null);
      setPrCommitFilesLoading(true);
      setSelectedPrFile(null);
    }
  });

  // Load PR commits list when a squash commit is opened.
  // Async writes are guarded by `cancelled` on cleanup.
  // react-doctor-disable-next-line react-doctor/no-set-state-after-await-in-effect
  useEffect(() => {
    if (!selectedHash || !prNumber || !projectId) return;
    let cancelled = false;
    void withCleanup(
      async () => {
        const result = await api.githubPRCommits(projectId, prNumber);
        if (!cancelled && result.isOk()) {
          setPrCommits(result.value.commits);
        }
      },
      () => {
        if (!cancelled) setPrCommitsLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [selectedHash, prNumber, projectId]);

  // Load files + patches for a specific PR commit when selected.
  // Async writes are guarded by `cancelled` on cleanup.
  // react-doctor-disable-next-line react-doctor/no-set-state-after-await-in-effect
  useEffect(() => {
    if (selectedPrCommit === 'all' || !prNumber || !projectId) return;
    let cancelled = false;
    void withCleanup(
      async () => {
        const result = await api.githubPRFiles(projectId, prNumber, selectedPrCommit);
        if (cancelled) return;
        if (result.isOk()) {
          setPrCommitFiles(result.value.files);
          setSelectedPrFile(result.value.files[0]?.filename ?? null);
        } else {
          setPrCommitFiles([]);
        }
      },
      () => {
        if (!cancelled) setPrCommitFilesLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [selectedPrCommit, prNumber, projectId]);

  const prDiffCache = useMemo(() => {
    const cache = new Map<string, string>();
    if (!prCommitFiles) return cache;
    for (const f of prCommitFiles) {
      if (f.patch) {
        cache.set(f.filename, `--- a/${f.filename}\n+++ b/${f.filename}\n${f.patch}`);
      }
    }
    return cache;
  }, [prCommitFiles]);

  const isViewingPrCommit = selectedPrCommit !== 'all';
  const showCommitSelect = canLoad && (prCommitsLoading || prCommits.length > 0);

  return {
    prCommits,
    prCommitsLoading,
    selectedPrCommit,
    setSelectedPrCommit,
    prCommitFiles,
    prCommitFilesLoading,
    selectedPrFile,
    setSelectedPrFile,
    prDiffCache,
    isViewingPrCommit,
    showCommitSelect,
  };
}
