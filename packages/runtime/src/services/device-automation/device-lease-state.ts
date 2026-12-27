/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The life of a thread's reservation of a device (openspec `device-emulator-queue`):
 *
 *   starting ──booted──▶ ready ──end──▶ releasing ──gone──▶ ended
 *   starting ──end─────▶ releasing        (gave up, or its thread is gone)
 *   starting | ready ──gone──▶ ended      (the emulator exited, the phone was unplugged)
 *
 * `releasing` keeps its place until the emulator is really gone, so the next one
 * does not start beside it. An `ended` reservation is removed from the store.
 * `device-leases.ts` is the only writer.
 */

export const LEASE_STATES = ['starting', 'ready', 'releasing'] as const;

export type LeaseState = (typeof LEASE_STATES)[number];
export type LeaseEvent = 'booted' | 'end' | 'gone';

const LEASE_TRANSITIONS: Record<LeaseState, Partial<Record<LeaseEvent, LeaseState | 'ended'>>> = {
  starting: { booted: 'ready', end: 'releasing', gone: 'ended' },
  ready: { end: 'releasing', gone: 'ended' },
  releasing: { gone: 'ended' },
};

/** The state after `event`, or null when `state` does not accept it. */
export function nextLeaseState(state: LeaseState, event: LeaseEvent): LeaseState | 'ended' | null {
  return LEASE_TRANSITIONS[state][event] ?? null;
}
