import { useDataQuery } from '../hooks';
import { walkthroughQuery } from './queries';

/** The thread's review walkthrough: `undefined` while loading, `null` when none exists. */
export function useWalkthrough(threadId: string | undefined) {
  const query = useDataQuery({
    ...walkthroughQuery(threadId ?? ''),
    enabled: Boolean(threadId),
  });
  return {
    walkthrough: threadId ? query.data : null,
    isLoading: Boolean(threadId) && query.isLoading,
    refetch: () => {
      void query.refetch();
    },
  };
}
