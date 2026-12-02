import type { FileDiffSummary, FileStatus, GitStatusInfo } from '@funny/shared';
import { FileCode, FilePlus, FileWarning, FileX } from 'lucide-react';

import type { SearchBarProps } from '@/components/ui/search-bar';

import type { ThreadBranchBarProps } from './ThreadBranchBar';

/**
 * Pure prop builders for `ReviewPane`: they turn review state into the props
 * of its child components so the pane itself stays free of branching.
 */

const fileStatusIcons: Record<FileStatus, typeof FileCode> = {
  added: FilePlus,
  modified: FileCode,
  deleted: FileX,
  renamed: FileCode,
  conflicted: FileWarning,
};

/** Header icon for the expanded diff, keyed by the file's git status. */
export function expandedFileIcon(summary: FileDiffSummary | undefined): typeof FileCode {
  if (!summary) return FileCode;
  return fileStatusIcons[summary.status] || FileCode;
}

type PrGitStatus = Pick<GitStatusInfo, 'prNumber' | 'prUrl' | 'prState'>;

/** Props of the branch bar: the thread's current branch and its PR, if any. */
export function buildBranchBar(
  gitStatus: PrGitStatus | undefined,
  projectId: string,
  branch: string | undefined,
): ThreadBranchBarProps {
  return {
    branch,
    projectId,
    pr: gitStatus?.prNumber
      ? {
          prNumber: gitStatus.prNumber,
          prUrl: gitStatus.prUrl ?? '',
          prState: gitStatus.prState ?? 'OPEN',
        }
      : null,
  };
}

/** The part of i18next's `t` the file count uses. */
type CountT = (key: string, options: { count: number }) => string;

/**
 * The Changes tab's file count, beside the search box: the files shown, out of
 * all of them while a filter hides some.
 */
export function fileCountLabel(t: CountT, shown: number, total: number): string {
  const files = t('review.toolbarCount.files', { count: shown });
  return shown === total ? files : `${shown}/${total}`;
}

/** Props of the Changes-tab file filter search bar. */
export function buildFileSearch({
  fileSearch,
  setFileSearch,
  caseSensitive,
  setCaseSensitive,
  matchCount,
  totalCount,
  placeholder,
  t,
}: {
  fileSearch: string;
  setFileSearch: (query: string) => void;
  caseSensitive: boolean;
  setCaseSensitive: (value: boolean) => void;
  matchCount: number;
  totalCount: number;
  placeholder: string;
  t: CountT;
}): SearchBarProps {
  return {
    query: fileSearch,
    onQueryChange: setFileSearch,
    placeholder,
    totalMatches: matchCount,
    resultLabel: fileCountLabel(t, matchCount, totalCount),
    caseSensitive,
    onCaseSensitiveChange: setCaseSensitive,
    onClose: fileSearch ? () => setFileSearch('') : undefined,
    autoFocus: false,
    testIdPrefix: 'review-file-filter',
  };
}
