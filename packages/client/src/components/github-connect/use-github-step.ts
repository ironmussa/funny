import { useEffect } from 'react';

import { useGithubConnection } from '@/data/github-connection/hooks';

/**
 * The user's next step, read again when they come back to the window: choosing
 * repositories happens in another tab, and GitHub tells nobody it is done.
 */
export function useGithubStep(projectId?: string, enabled = true) {
  const query = useGithubConnection(projectId, enabled);
  const { refetch, data } = query;
  const pending = enabled && data?.step !== 'ready';
  useEffect(() => {
    if (!pending) return;
    const onFocus = () => void refetch();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [pending, refetch]);
  return query;
}
