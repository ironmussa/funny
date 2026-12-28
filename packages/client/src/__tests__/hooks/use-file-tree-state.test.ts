import { describe, expect, test } from 'bun:test';

import type { FileDiffSummary } from '@funny/shared';
import { renderHook } from '@testing-library/react';

import { useFileTreeState } from '@/hooks/use-file-tree-state';

const summaries: FileDiffSummary[] = ['data/sales.csv', 'src/csv.ts', 'src/app.ts'].map((path) => ({
  path,
  status: 'modified',
  staged: false,
}));

function shown(fileSearch: string): string[] {
  const { result } = renderHook(() =>
    useFileTreeState({
      summaries,
      fileSearch,
      fileSearchCaseSensitive: false,
      effectiveThreadId: 'thread-1',
      projectModeId: null,
    }),
  );
  return result.current.filteredDiffs.map((file) => file.path);
}

describe('useFileTreeState search', () => {
  test('a glob keeps the files it matches', () => {
    expect(shown('*.csv')).toEqual(['data/sales.csv']);
  });

  test('a plain text is still a substring of the path', () => {
    expect(shown('CSV')).toEqual(['data/sales.csv', 'src/csv.ts']);
  });
});
