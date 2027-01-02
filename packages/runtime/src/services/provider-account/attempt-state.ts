/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: policy
 * @domain layer: domain
 *
 * The states of one sign-in attempt. The only writer is the sign-in service.
 */

import type { SignInState } from '@funny/shared/provider-account';

export type SignInEvent =
  | 'prompted'
  | 'code_submitted'
  | 'succeeded'
  | 'failed'
  | 'cancel'
  | 'expire';

const END = {
  succeeded: 'succeeded',
  failed: 'failed',
  cancel: 'cancelled',
  expire: 'expired',
} as const;

const TRANSITIONS: Record<SignInState, Partial<Record<SignInEvent, SignInState>>> = {
  starting: { prompted: 'awaiting_user', ...END },
  awaiting_user: { code_submitted: 'verifying', ...END },
  verifying: END,
  succeeded: {},
  failed: {},
  cancelled: {},
  expired: {},
};

/** The state after `event`, or null when the attempt does not accept it. */
export function nextSignInState(state: SignInState, event: SignInEvent): SignInState | null {
  return TRANSITIONS[state][event] ?? null;
}
