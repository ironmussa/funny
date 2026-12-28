/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The life of a thread's request for a phone (openspec `device-connect-phone`, D8):
 *
 *   pending ──connect──▶ connected
 *   pending ──decline──▶ declined     (the owner)
 *   pending ──expire───▶ expired      (nobody answered in time)
 *   pending ──cancel───▶ cancelled    (its thread is gone, or no longer asks)
 *
 * `phone-requests.ts` is the only writer, inside the book's serialized step.
 */

import type { PhoneRequestState } from '@funny/shared/phone-connect';

export const PHONE_REQUEST_STATES = [
  'pending',
  'connected',
  'declined',
  'expired',
  'cancelled',
] as const satisfies readonly PhoneRequestState[];

export type PhoneRequestOutcome = Exclude<PhoneRequestState, 'pending'>;
export type PhoneRequestEvent = 'connect' | 'decline' | 'expire' | 'cancel';

const TRANSITIONS: Record<
  PhoneRequestState,
  Partial<Record<PhoneRequestEvent, PhoneRequestOutcome>>
> = {
  pending: { connect: 'connected', decline: 'declined', expire: 'expired', cancel: 'cancelled' },
  connected: {},
  declined: {},
  expired: {},
  cancelled: {},
};

/** The state after `event`, or null when `state` does not accept it. */
export function nextPhoneRequestState(
  state: PhoneRequestState,
  event: PhoneRequestEvent,
): PhoneRequestOutcome | null {
  return TRANSITIONS[state][event] ?? null;
}
