import type { PhoneRequestView } from '@funny/shared/phone-connect';

import { useDataQuery } from '../hooks';
import { phoneRequestQuery } from './queries';

interface PhoneRequestRead {
  request: PhoneRequestView | undefined;
  failed: boolean;
}

/** A request for a phone, and whether reading it failed; `requestId` null reads nothing. */
export function usePhoneRequest(
  threadId: string | undefined,
  requestId: string | null,
): PhoneRequestRead {
  const result = useDataQuery({
    ...phoneRequestQuery(threadId ?? '', requestId ?? ''),
    enabled: !!threadId && !!requestId,
  });
  return { request: result.data, failed: result.isError };
}
