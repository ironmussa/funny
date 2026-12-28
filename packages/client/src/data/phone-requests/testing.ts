import type { PhoneRequestView } from '@funny/shared/phone-connect';

import { storePhoneRequest } from './queries';

/** A request for a phone as the runner answers it, for tests and stories. */
export function buildPhoneRequest(overrides: Partial<PhoneRequestView> = {}): PhoneRequestView {
  return {
    id: 'phone-1',
    threadId: 'thread-1',
    reason: 'Check that the game answers two fingers at once',
    state: 'pending',
    expiresAt: Date.UTC(2026, 11, 28, 10, 30),
    serial: null,
    model: null,
    ...overrides,
  };
}

/** Put a request in the session's cache, as if the runner had answered it. */
export const seedPhoneRequest = (view: PhoneRequestView) => storePhoneRequest(view);
