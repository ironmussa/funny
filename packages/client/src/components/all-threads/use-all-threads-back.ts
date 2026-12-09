import { useCallback } from 'react';
import type { NavigateFunction } from 'react-router-dom';

import { buildPath } from '@/lib/url';
import { buildThreadPath } from '@/navigation/thread-paths';

/** Back button: return to the thread the view was opened from, or the filtered project. */
export function useAllThreadsBack(
  navigate: NavigateFunction,
  projectFilter: string | null,
  searchParams: URLSearchParams,
) {
  return useCallback(() => {
    const returnThreadId = searchParams.get('returnThread');
    if (returnThreadId) {
      navigate(buildThreadPath({ id: returnThreadId }));
      return;
    }
    if (projectFilter) {
      navigate(buildPath(`/projects/${projectFilter}`));
    }
  }, [navigate, projectFilter, searchParams]);
}
