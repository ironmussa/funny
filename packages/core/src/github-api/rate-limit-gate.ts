/**
 * The rate-limit gate of one GitHub credential: a circuit breaker whose
 * "open" time is the one GitHub names.
 *
 *   open ──limited──▶ cooling ──(time is up, next read)──▶ probing
 *    ▲                   ▲                                    │
 *    └────answered───────┼────────────────────────────────────┤
 *                        └──────────limited / failed──────────┘
 *
 * - `open`: reads go to GitHub.
 * - `cooling`: GitHub said to back off until `until`; reads are refused here.
 * - `probing`: the cooldown is over and ONE read is trying GitHub; the others
 *   are still refused, so a recovering credential gets one call, not a burst.
 *
 * Both functions are pure: the gateway keeps the state and passes the time.
 */

export type GateState =
  | { kind: 'open' }
  | { kind: 'cooling'; until: number }
  | { kind: 'probing'; since: number };

export const OPEN_GATE: GateState = { kind: 'open' };

/** A probe that has not settled after this long is given up on: the next read probes. */
export const PROBE_TIMEOUT_MS = 30_000;
/** How long a read refused while another one probes should wait. */
const PROBE_RETRY_MS = 1_000;

export type Admission =
  | { kind: 'pass' }
  /** The read goes to GitHub as the credential's probe. */
  | { kind: 'probe' }
  | { kind: 'refuse'; retryAfterMs: number };

/** A read's admission, and the gate's state after asking. */
export interface Admitted {
  state: GateState;
  admission: Admission;
}

/** Whether a read may go to GitHub now. */
export function admit(state: GateState, now: number): Admitted {
  switch (state.kind) {
    case 'open':
      return { state, admission: { kind: 'pass' } };
    case 'cooling':
      if (now < state.until) {
        return { state, admission: { kind: 'refuse', retryAfterMs: state.until - now } };
      }
      return { state: { kind: 'probing', since: now }, admission: { kind: 'probe' } };
    case 'probing':
      if (now - state.since >= PROBE_TIMEOUT_MS) {
        return { state: { kind: 'probing', since: now }, admission: { kind: 'probe' } };
      }
      return { state, admission: { kind: 'refuse', retryAfterMs: PROBE_RETRY_MS } };
  }
}

export type GateOutcome =
  /** GitHub refused for its rate limit; it may be asked again at `until`. */
  | { kind: 'limited'; until: number }
  /** GitHub answered something that is not a rate limit. */
  | { kind: 'answered' }
  /** No answer (network, timeout): it says nothing about the limit. */
  | { kind: 'failed' };

/**
 * The state after a call settled. `probe` says the call was the credential's
 * probe: only a probe's answer ends a cooldown (a write, or a read sent before
 * the limit, may still be answered while the credential is limited).
 */
export function settle(
  state: GateState,
  outcome: GateOutcome,
  probe: boolean,
  now: number,
): GateState {
  if (outcome.kind === 'limited') {
    const until = state.kind === 'cooling' ? Math.max(state.until, outcome.until) : outcome.until;
    return { kind: 'cooling', until };
  }
  if (state.kind !== 'probing' || !probe) return state;
  // A probe without an answer leaves the next read to probe again.
  return outcome.kind === 'answered' ? OPEN_GATE : { kind: 'cooling', until: now };
}

/** Default cooldown when GitHub names no time. */
const DEFAULT_COOLDOWN_MS = 60_000;
const MIN_COOLDOWN_MS = 1_000;
/** A longer wait is cut here: the probe then asks GitHub again. */
const MAX_COOLDOWN_MS = 15 * 60_000;

/**
 * Whether a 403 / 429 is GitHub's rate limit rather than a refusal: 429
 * always; a 403 that says to wait (`retry-after`), reports the primary limit
 * used up (`x-ratelimit-remaining: 0`), or names the limit in its body (a
 * secondary limit).
 */
export function isRateLimitRefusal(status: number, headers: Headers, bodyText: string): boolean {
  if (status === 429) return true;
  if (status !== 403) return false;
  return (
    headers.get('retry-after') != null ||
    headers.get('x-ratelimit-remaining') === '0' ||
    /rate limit/i.test(bodyText)
  );
}

/**
 * When a rate-limited credential may be asked again: `retry-after` (seconds),
 * else `x-ratelimit-reset` (epoch seconds), else a default; bounded so a bad
 * header cannot stop a credential for hours.
 */
export function cooldownUntil(headers: Headers, now: number): number {
  const retryAfter = headers.get('retry-after')?.trim();
  const reset = headers.get('x-ratelimit-reset')?.trim();
  let ms = DEFAULT_COOLDOWN_MS;
  if (retryAfter && /^\d+$/.test(retryAfter)) ms = Number(retryAfter) * 1000;
  else if (reset && /^\d+$/.test(reset)) ms = Number(reset) * 1000 - now;
  return now + Math.min(Math.max(ms, MIN_COOLDOWN_MS), MAX_COOLDOWN_MS);
}
