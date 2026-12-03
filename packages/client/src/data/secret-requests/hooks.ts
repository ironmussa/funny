import type { SecretRequestView } from '@/lib/api/secret-requests';

import { useDataQuery } from '../hooks';
import { secretRequestQuery } from './queries';

/** A secret request as its card reads it. */
export interface SecretRequestRead {
  request: SecretRequestView | undefined;
  /** Reading it failed (not found, or no access). */
  failed: boolean;
}

/** A secret request as its card shows it, with whether reading it failed. */
export function useSecretRequest(
  threadId: string | undefined,
  requestId: string | undefined,
): SecretRequestRead {
  const result = useDataQuery({
    ...secretRequestQuery(threadId ?? '', requestId ?? ''),
    enabled: !!threadId && !!requestId,
  });
  return { request: result.data, failed: result.isError };
}
