import { describe, expect, it, vi } from 'bun:test';

import type { FileDiffSummary } from '@funny/shared';
import { FileCode, FilePlus, FileWarning, FileX } from 'lucide-react';

import {
  buildBranchBar,
  buildFileSearch,
  expandedFileIcon,
} from '@/components/review-pane/review-pane-props';

const summary = (status: FileDiffSummary['status']): FileDiffSummary => ({
  path: 'a.ts',
  status,
  staged: false,
});

describe('expandedFileIcon', () => {
  it('falls back to FileCode without a summary', () => {
    expect(expandedFileIcon(undefined)).toBe(FileCode);
  });

  it('maps each git status to its icon', () => {
    expect(expandedFileIcon(summary('added'))).toBe(FilePlus);
    expect(expandedFileIcon(summary('modified'))).toBe(FileCode);
    expect(expandedFileIcon(summary('deleted'))).toBe(FileX);
    expect(expandedFileIcon(summary('renamed'))).toBe(FileCode);
    expect(expandedFileIcon(summary('conflicted'))).toBe(FileWarning);
    // SAFETY: deliberately outside FileStatus, to cover a status a newer server may send.
    expect(expandedFileIcon(summary('unknown' as FileDiffSummary['status']))).toBe(FileCode);
  });
});

describe('buildBranchBar', () => {
  it('has no PR without a PR number', () => {
    expect(buildBranchBar(undefined, 'p1', 'main')).toEqual({
      branch: 'main',
      projectId: 'p1',
      pr: null,
    });
    expect(buildBranchBar({}, 'p1', 'main').pr).toBeNull();
    expect(buildBranchBar({ prNumber: 0 }, 'p1', undefined).pr).toBeNull();
  });

  it('defaults url and state', () => {
    expect(buildBranchBar({ prNumber: 7 }, 'p1', 'feat').pr).toEqual({
      prNumber: 7,
      prUrl: '',
      prState: 'OPEN',
    });
  });

  it('passes through url and state', () => {
    expect(
      buildBranchBar({ prNumber: 7, prUrl: 'https://x/7', prState: 'MERGED' }, '', 'feat'),
    ).toEqual({
      branch: 'feat',
      projectId: '',
      pr: { prNumber: 7, prUrl: 'https://x/7', prState: 'MERGED' },
    });
  });
});

describe('buildFileSearch', () => {
  const base = {
    setFileSearch: vi.fn(),
    caseSensitive: true,
    setCaseSensitive: vi.fn(),
    matchCount: 2,
    totalCount: 5,
    placeholder: 'Filter files…',
    t: (_key: string, opts: { count: number }) => `${opts.count} files`,
  };

  it('shows the file count and no close button with an empty query', () => {
    const props = buildFileSearch({ ...base, matchCount: 5, fileSearch: '' });
    expect(props).toMatchObject({
      query: '',
      totalMatches: 5,
      resultLabel: '5 files',
      caseSensitive: true,
      autoFocus: false,
      testIdPrefix: 'review-file-filter',
      placeholder: 'Filter files…',
    });
    expect(props.onClose).toBeUndefined();
  });

  it('shows matches/total and clears the query on close', () => {
    const setFileSearch = vi.fn();
    const props = buildFileSearch({ ...base, fileSearch: 'foo', setFileSearch });
    expect(props.resultLabel).toBe('2/5');
    props.onClose!();
    expect(setFileSearch).toHaveBeenCalledWith('');
    props.onQueryChange('bar');
    expect(setFileSearch).toHaveBeenCalledWith('bar');
  });
});
