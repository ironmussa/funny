import { useDataQuery } from '../hooks';
import { codeTourQuery } from './queries';

/** The thread's code tour: `undefined` while loading, `null` when none exists. */
export function useCodeTour(threadId: string | undefined) {
  const query = useDataQuery({
    ...codeTourQuery(threadId ?? ''),
    enabled: Boolean(threadId),
  });
  return {
    codeTour: threadId ? query.data : null,
    isLoading: Boolean(threadId) && query.isLoading,
    refetch: () => {
      void query.refetch();
    },
  };
}
