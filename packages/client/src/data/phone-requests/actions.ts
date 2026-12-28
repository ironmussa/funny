import type { DomainError } from '@funny/shared/errors';
import type { PhoneRequestView } from '@funny/shared/phone-connect';
import type { ResultAsync } from 'neverthrow';

import { deviceApi } from '@/lib/api/device';

import { storePhoneRequest } from './queries';

/** Say no to an agent's request for a phone; the runner tells the agent. */
export function declinePhoneRequest(
  threadId: string,
  requestId: string,
): ResultAsync<PhoneRequestView, DomainError> {
  return deviceApi.declinePhoneRequest(threadId, requestId).andTee((view) => {
    storePhoneRequest(view);
  });
}
