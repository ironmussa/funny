import { setup, transition } from 'xstate';

/**
 * Thread sandbox lifecycle state machine (change thread-sandboxes), shared by
 * the server (which enforces it on every state write) and the client (which
 * renders the states). The single source of truth for which sandbox states
 * exist and which transitions are legal.
 *
 *   queued ──START──▶ provisioning ──REQUEUE──▶ queued (the plan had no place after all)
 *
 *   provisioning ──INSTALL──▶ installing ──CONNECT──▶ connecting
 *        │ └────────────────CONNECT (template)─────────▲
 *        ▼                                             │
 *   connecting ──BOOTSTRAP──▶ bootstrapping ──READY──▶ running
 *        └───────────────────READY (no checkout)──────▲
 *
 *   running ──STOP──▶ stopping ──STOPPED──▶ stopped ──RESUME──▶ connecting
 *                        └──STOP_FAILED──▶ running (the machine is still up)
 *   connecting ──REFUSED──▶ stopped (the plan had no place for the wake: nothing started)
 *   connecting ──STOP──▶ stopping (a wake that failed or was abandoned: the disk is kept)
 *
 * FAIL (→ failed) and LOST (→ lost: the machine is gone or its disk expired)
 * are accepted from every non-final state. A failed or lost sandbox is only
 * replaced by provisioning a new generation, never transitioned.
 *
 * A machine exists, or is about to, in the states of `PLACE_SANDBOX_STATES`:
 * they are what a connection's maximum counts (openspec factory-sandbox-capacity).
 */

export type SandboxState =
  /** Waits for a place in its connection: no machine was asked for yet. */
  | 'queued'
  | 'provisioning'
  | 'installing'
  | 'connecting'
  | 'bootstrapping'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'failed'
  | 'lost';

export type SandboxEventType =
  /** A place was claimed for a sandbox that waited. */
  | 'START'
  /** The provider refused the create for lack of room: it waits again. */
  | 'REQUEUE'
  /** The provider refused the wake for lack of room: the machine still sleeps. */
  | 'REFUSED'
  | 'INSTALL'
  | 'CONNECT'
  | 'BOOTSTRAP'
  | 'READY'
  | 'STOP'
  | 'STOPPED'
  /** The provider refused to stop the machine: it is still running. */
  | 'STOP_FAILED'
  | 'RESUME'
  | 'FAIL'
  | 'LOST';

export const SANDBOX_STATES: readonly SandboxState[] = [
  'queued',
  'provisioning',
  'installing',
  'connecting',
  'bootstrapping',
  'running',
  'stopping',
  'stopped',
  'failed',
  'lost',
];

/** States that take one of the machines a connection may run at once. */
export const PLACE_SANDBOX_STATES: readonly SandboxState[] = [
  'provisioning',
  'installing',
  'connecting',
  'bootstrapping',
  'running',
  'stopping',
];

/** States in which the thread has a sandbox waiting, being prepared or used. */
export const ACTIVE_SANDBOX_STATES: ReadonlySet<SandboxState> = new Set([
  'queued',
  'provisioning',
  'installing',
  'connecting',
  'bootstrapping',
  'running',
]);

const broken = { FAIL: 'failed', LOST: 'lost' } as const;

interface SandboxMachineTypes {
  events: { type: SandboxEventType };
}

export const sandboxMachine = setup({
  // SAFETY: xstate's `types` is a type-only carrier; the empty object is never read at runtime.
  types: {} as SandboxMachineTypes,
}).createMachine({
  id: 'thread-sandbox',
  initial: 'queued',
  states: {
    queued: { on: { START: 'provisioning', ...broken } },
    provisioning: {
      on: { INSTALL: 'installing', CONNECT: 'connecting', REQUEUE: 'queued', ...broken },
    },
    installing: { on: { CONNECT: 'connecting', ...broken } },
    connecting: {
      // STOP: a wake abandoned before its runner reconnected goes back to sleep.
      on: {
        BOOTSTRAP: 'bootstrapping',
        READY: 'running',
        STOP: 'stopping',
        REFUSED: 'stopped',
        ...broken,
      },
    },
    bootstrapping: { on: { READY: 'running', ...broken } },
    running: { on: { STOP: 'stopping', ...broken } },
    stopping: { on: { STOPPED: 'stopped', STOP_FAILED: 'running', ...broken } },
    stopped: { on: { RESUME: 'connecting', ...broken } },
    failed: { type: 'final' },
    lost: { type: 'final' },
  },
});

/** The state `event` leads to from `from`, or null when the transition is illegal. */
export function nextSandboxState(from: SandboxState, event: SandboxEventType): SandboxState | null {
  const snapshot = sandboxMachine.resolveState({ value: from, context: undefined });
  if (!snapshot.can({ type: event })) return null;
  const [next] = transition(sandboxMachine, snapshot, { type: event });
  // SAFETY: the machine is flat and its state names are the SandboxState values,
  // so the snapshot value is one of them.
  return next.value as SandboxState;
}

/** Every state an event may be applied from, with the (single) state it leads to. */
export function sandboxTransitionsFor(event: SandboxEventType): {
  from: SandboxState[];
  to: SandboxState;
} | null {
  let to: SandboxState | null = null;
  const from: SandboxState[] = [];
  for (const state of SANDBOX_STATES) {
    const next = nextSandboxState(state, event);
    if (next) {
      from.push(state);
      to = next;
    }
  }
  return to ? { from, to } : null;
}
