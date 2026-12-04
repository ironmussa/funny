/**
 * The secret request state machine (openspec agent-secret-requests), declared
 * once. Every writer moves a row with a compare-and-set on its from-state, so
 * two answers, or an answer racing the expiry, change it once.
 *
 *   pending ──answer──▶ saved ──deliver──▶ delivered ──remove──▶ removed
 *   pending ──decline──▶ declined
 *   pending ──expire───▶ expired
 *   pending | saved ──cancel──▶ cancelled      (thread archived or deleted;
 *                                               or, pending only, replaced by
 *                                               a newer request for its name)
 *   saved ──reopen──▶ pending                  (a `secret` answer failed to save)
 */

import type { SecretRequestState } from '@funny/shared/contracts/secret-requests';

export const SECRET_REQUEST_TRANSITIONS = {
  answer: { from: ['pending'], to: 'saved' },
  reopen: { from: ['saved'], to: 'pending' },
  deliver: { from: ['saved'], to: 'delivered' },
  remove: { from: ['delivered'], to: 'removed' },
  decline: { from: ['pending'], to: 'declined' },
  expire: { from: ['pending'], to: 'expired' },
  cancel: { from: ['pending', 'saved'], to: 'cancelled' },
} as const satisfies Record<
  string,
  { from: readonly SecretRequestState[]; to: SecretRequestState }
>;

export type SecretRequestEvent = keyof typeof SECRET_REQUEST_TRANSITIONS;

/** The state `event` moves a request in `state` to, or null when it may not. */
export function nextSecretRequestState(
  state: SecretRequestState,
  event: SecretRequestEvent,
): SecretRequestState | null {
  const transition = SECRET_REQUEST_TRANSITIONS[event];
  const from: readonly SecretRequestState[] = transition.from;
  return from.includes(state) ? transition.to : null;
}
