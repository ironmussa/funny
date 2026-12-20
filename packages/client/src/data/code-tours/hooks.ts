import { useDataQuery } from '../hooks';
import { codeTourQuery, codeToursListQuery } from './queries';

/** All code tours for the signed-in user, newest first. */
export function useCodeTours() {
  const query = useDataQuery(codeToursListQuery());
  return {
    tours: query.data,
    isLoading: query.isLoading,
    refetch: () => {
      void query.refetch();
    },
  };
}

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
