/**
 * @domain subdomain: Runner Infrastructure
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Starts the sandboxes that wait for a machine, as their connection has room
 * (openspec factory-sandbox-capacity). The line itself is in the database
 * (`sandbox-queue.ts`), so any server may start the next one and a restart
 * loses nothing: this holds only timers and the starts it is running.
 *
 * A connection is looked at when a thread joins its line, when one of its
 * machines stops, when its pace allows the next start, and on every lifecycle
 * pass. While work waits with no machine free, idle ones are stopped.
 */

import { errorMessage } from '@funny/shared/errors';
import { ACTIVE_SANDBOX_STATES, type SandboxState } from '@funny/shared/sandbox-machine';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import type {
  SandboxQueue,
  SandboxQueueEntry,
  SandboxQueuePayload,
  WaitingSandbox,
} from './sandbox-queue.js';
import type { ThreadSandboxControl } from './thread-sandbox-control.js';
import type { ProvisionError } from './thread-sandbox-service.js';
import type { ThreadSandboxStore } from './thread-sandbox-store.js';

/** Hands a started sandbox its messages, or tells the thread why it did not start. */
export interface SandboxStarter {
  /** A thread that has to wait for a machine shows as being set up. */
  markWaiting(threadId: string): Promise<void>;
  deliver(entry: SandboxQueueEntry): Promise<void>;
  fail(entry: SandboxQueueEntry, phase: 'setup' | 'wake', error: ProvisionError): Promise<void>;
  /** The machine to wake is gone: put the message in line for a new one. */
  replace(entry: SandboxQueueEntry): Promise<void>;
}

export interface SandboxGateDeps {
  queue: SandboxQueue;
  store: Pick<ThreadSandboxStore, 'get' | 'transition'>;
  control: Pick<ThreadSandboxControl, 'resume'>;
  /** Prepare the machine of a new sandbox that has its place. */
  startCreate(entry: SandboxQueueEntry): Promise<StartResult>;
  starter: SandboxStarter;
  /** Stop up to `count` machines nobody uses; yields how many stopped. */
  reclaim(connectionId: string, count: number): Promise<number>;
  wakeTimeoutMs?: number;
  now?: () => number;
  /** Run `fn` after `ms`; yields how to cancel it. */
  schedule?: (fn: () => void, ms: number) => () => void;
}

type StartResult = Result<unknown, ProvisionError>;

/** Bound on how long a wake may take. */
export const WAKE_TIMEOUT_MS = 90_000;
/** How often a full connection looks again for a machine it may stop. */
const FULL_RECHECK_MS = 15_000;
/** Machines stopped for waiting work in one go. */
const RECLAIM_AT_ONCE = 4;
/** An entry whose start is not running here: another server may still be on it. */
const ORPHAN_GRACE_MS = 60_000;

const afterTimeout = (fn: () => void, ms: number): (() => void) => {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
};

const isGone = (error: ProvisionError) =>
  error.kind === 'sandbox' && (error.cause === 'expired' || error.cause === 'not-found');

const complain = (what: string, connectionId: string, error: string) =>
  log.warn(what, { namespace: 'thread-sandboxes', connectionId, error });

/** Runs what is in line: a start and its outcome, and what a dead server left behind. */
function createEntryRunner(
  deps: SandboxGateDeps,
  now: () => number,
  /** Something it ran for the connection ended. */
  onSettled: (connectionId: string) => void,
) {
  /** Starts, wakes and deliveries this server is running. */
  const active = new Map<string, Promise<void>>();

  /** Run `work` for a thread, once at a time, then look at its connection again. */
  function track(entry: SandboxQueueEntry, work: () => Promise<void>): void {
    const running = work()
      .catch((error) => {
        log.error('Sandbox start crashed', {
          namespace: 'thread-sandboxes',
          threadId: entry.threadId,
          error: errorMessage(error),
        });
      })
      .finally(() => {
        active.delete(entry.threadId);
        onSettled(entry.connectionId);
      });
    active.set(entry.threadId, running);
  }

  /** Run `use` with what waits with the thread, if this caller is the one that takes it. */
  async function withTaken(
    threadId: string,
    use: (entry: SandboxQueueEntry) => Promise<void>,
  ): Promise<void> {
    const taken = await deps.queue.take(threadId);
    if (taken.isErr()) throw new Error(taken.error);
    if (taken.value) await use(taken.value);
  }

  const deliver = (threadId: string) =>
    withTaken(threadId, (entry) => {
      metric('thread_sandboxes.waited_ms', now() - Date.parse(entry.queuedAt), {
        type: 'gauge',
        unit: 'ms',
        attributes: { kind: entry.kind },
      });
      return deps.starter.deliver(entry);
    });

  /** The provider had no room: the connection waits, and the sandbox is in line again. */
  async function refusedStart(connectionId: string, error: ProvisionError): Promise<void> {
    if (error.kind !== 'refused') return;
    metric('thread_sandboxes.starts_refused', 1, {
      unit: '1',
      attributes: { cause: error.cause },
    });
    const held = await deps.queue.hold(connectionId, error, now());
    if (held.isErr()) complain('Could not hold a sandbox connection', connectionId, held.error);
  }

  /**
   * Whether the thread has a sandbox after its start failed: the start leaves its
   * own row `failed`, so a live one belongs to a request that replaced it.
   */
  async function replacedMeanwhile(threadId: string): Promise<boolean> {
    const row = await deps.store.get(threadId);
    // SAFETY: thread_sandboxes.state is written only by the store's put ('queued') and transition (a machine rule's target).
    return row.isOk() && ACTIVE_SANDBOX_STATES.has(row.value?.state as SandboxState);
  }

  async function runEntry(entry: SandboxQueueEntry): Promise<void> {
    const { threadId, connectionId } = entry;
    const result: StartResult =
      entry.kind === 'create'
        ? await deps.startCreate(entry)
        : await deps.control.resume(
            threadId,
            AbortSignal.timeout(deps.wakeTimeoutMs ?? WAKE_TIMEOUT_MS),
            { placed: true },
          );
    if (result.isOk()) return deliver(threadId);
    const { error } = result;
    if (error.kind === 'refused') return refusedStart(connectionId, error);
    // What is in line now is the other request's: its own start takes it.
    if (entry.kind === 'create' && (await replacedMeanwhile(threadId))) return;
    await withTaken(threadId, (taken) => {
      if (entry.kind === 'wake' && isGone(error)) return deps.starter.replace(taken);
      return deps.starter.fail(taken, entry.kind === 'create' ? 'setup' : 'wake', error);
    });
  }

  /** What to do with an entry whose sandbox is not where a start would take it from. */
  async function settleEntry(entry: WaitingSandbox): Promise<void> {
    if (active.has(entry.threadId)) return;
    if (!entry.threadExists) return withTaken(entry.threadId, async () => {});
    const idleFor = now() - Date.parse(entry.sandboxUpdatedAt ?? entry.queuedAt);
    if (entry.state === 'running') {
      // Someone else woke it. A new sandbox's own start delivers, unless its server died.
      if (entry.kind === 'wake' || idleFor >= ORPHAN_GRACE_MS) {
        track(entry, () => deliver(entry.threadId));
      }
      return;
    }
    const dead = entry.state === null || entry.state === 'failed' || entry.state === 'lost';
    const asleep = entry.kind === 'create' && entry.state === 'stopped';
    if ((!dead && !asleep) || idleFor < ORPHAN_GRACE_MS) return;
    track(entry, () =>
      withTaken(entry.threadId, (taken) => {
        if (entry.kind === 'wake' && entry.state !== null) return deps.starter.replace(taken);
        const message = entry.error ?? 'The sandbox setup was interrupted.';
        return deps.starter.fail(taken, 'setup', { kind: 'storage', message });
      }),
    );
  }

  async function settleEntries(connectionId?: string): Promise<WaitingSandbox[]> {
    const waiting = await deps.queue.list(connectionId);
    if (waiting.isErr()) {
      complain('Could not read the waiting sandboxes', connectionId ?? '*', waiting.error);
      return [];
    }
    for (const entry of waiting.value) await settleEntry(entry);
    return waiting.value;
  }

  /** The connection was removed: nothing in its line can start. */
  async function failLine(connectionId: string): Promise<void> {
    const waiting = await deps.queue.list(connectionId);
    if (waiting.isErr()) return;
    const error: ProvisionError = {
      kind: 'connection',
      message: 'The sandbox connection was removed.',
    };
    for (const entry of waiting.value) {
      if (active.has(entry.threadId)) continue;
      if (entry.state === 'queued') {
        await deps.store.transition(entry.threadId, 'FAIL', { error: error.message });
      }
      await withTaken(entry.threadId, (taken) =>
        deps.starter.fail(taken, entry.kind === 'create' ? 'setup' : 'wake', error),
      );
    }
  }

  /** `queued` rows no line knows: their thread is told, so it can be retried. */
  async function failStrays(): Promise<void> {
    const strays = await deps.queue.strays(new Date(now() - ORPHAN_GRACE_MS).toISOString());
    if (strays.isErr()) return;
    for (const threadId of strays.value) {
      const row = await deps.store.get(threadId);
      const error: ProvisionError = {
        kind: 'storage',
        message: 'The sandbox request was interrupted.',
      };
      const moved = await deps.store.transition(threadId, 'FAIL', { error: error.message });
      if (row.isErr() || !row.value || moved.isErr() || !moved.value.applied) continue;
      const { connectionId, userId, createdAt } = row.value;
      await deps.starter.fail(
        {
          threadId,
          connectionId,
          userId,
          kind: 'create',
          rank: 0,
          queuedAt: createdAt,
          payload: {},
        },
        'setup',
        error,
      );
    }
  }

  return { active, track, runEntry, refusedStart, settleEntries, failLine, failStrays };
}

export function createSandboxGate(deps: SandboxGateDeps) {
  const now = deps.now ?? Date.now;
  const schedule = deps.schedule ?? afterTimeout;
  const timers = new Map<string, () => void>();
  /** Per connection: the look in progress, and whether to look again after it. */
  const looking = new Map<string, { again: boolean }>();
  const reclaiming = new Set<string>();
  let stopped = false;

  const lookAfter = (connectionId: string, ms: number) => {
    timers.get(connectionId)?.();
    timers.delete(connectionId);
    if (stopped) return;
    timers.set(
      connectionId,
      schedule(
        () => {
          timers.delete(connectionId);
          poke(connectionId);
        },
        Math.max(0, ms),
      ),
    );
  };

  const entries = createEntryRunner(deps, now, (connectionId) => poke(connectionId));

  /** Stop machines nobody uses, for the work in line. */
  function makeRoom(connectionId: string): void {
    if (reclaiming.has(connectionId)) return;
    reclaiming.add(connectionId);
    void (async () => {
      const waiting = await deps.queue.list(connectionId);
      const startable = waiting.isOk()
        ? waiting.value.filter((e) => e.state === 'queued' || e.state === 'stopped').length
        : 0;
      if (startable === 0) return;
      await deps.reclaim(connectionId, Math.min(startable, RECLAIM_AT_ONCE));
    })()
      .catch((error) =>
        complain(
          'Could not stop idle sandboxes for waiting work',
          connectionId,
          errorMessage(error),
        ),
      )
      .finally(() => reclaiming.delete(connectionId));
  }

  /** Start everything the connection has room for now. */
  async function startWaiting(connectionId: string): Promise<void> {
    while (!stopped) {
      const claim = await deps.queue.claimNext(connectionId, now());
      if (claim.isErr()) {
        complain('Could not claim a place for a sandbox', connectionId, claim.error);
        return lookAfter(connectionId, ORPHAN_GRACE_MS);
      }
      switch (claim.value.kind) {
        case 'granted': {
          const { entry } = claim.value;
          entries.track(entry, () => entries.runEntry(entry));
          break;
        }
        case 'later':
          return lookAfter(connectionId, claim.value.until - now());
        case 'full':
          makeRoom(connectionId);
          return lookAfter(connectionId, FULL_RECHECK_MS);
        case 'no-connection':
          return entries.failLine(connectionId);
        case 'idle':
          return;
      }
    }
  }

  /** Look at a connection now; calls while it looks become one more look. */
  function poke(connectionId: string): void {
    if (stopped) return;
    const current = looking.get(connectionId);
    if (current) {
      current.again = true;
      return;
    }
    const state = { again: false };
    looking.set(connectionId, state);
    void (async () => {
      do {
        state.again = false;
        await entries.settleEntries(connectionId);
        await startWaiting(connectionId);
      } while (state.again && !stopped);
    })()
      .catch((error) =>
        complain('Could not start waiting sandboxes', connectionId, errorMessage(error)),
      )
      .finally(() => looking.delete(connectionId));
  }

  const gate = {
    poke,

    /** A machine of the connection stopped or is gone. */
    async machineFreed(connectionId: string): Promise<void> {
      const cleared = await deps.queue.machineFreed(connectionId);
      if (cleared.isErr()) complain('Could not note a free machine', connectionId, cleared.error);
      poke(connectionId);
    },

    /** Look at every connection with work in line, and settle what a dead server left. */
    async pass(): Promise<void> {
      await entries.failStrays();
      const waiting = await deps.queue.list();
      if (waiting.isErr()) {
        complain('Could not read the line', '*', waiting.error);
        return;
      }
      for (const id of new Set(waiting.value.map((entry) => entry.connectionId))) poke(id);
    },

    /**
     * Wake the thread's stopped sandbox now, or fail with `waiting` when it has
     * to stand in line (the caller then leaves its message there).
     */
    async wake(
      threadId: string,
      options: { fromPerson: boolean; signal: AbortSignal },
    ): Promise<Result<string, ProvisionError>> {
      const row = await deps.store.get(threadId);
      const rank = await deps.queue.wakeRank(threadId, options.fromPerson);
      if (row.isErr()) return err({ kind: 'storage', message: row.error });
      if (rank.isErr()) return err({ kind: 'storage', message: rank.error });
      if (!row.value) {
        return err({ kind: 'sandbox', message: 'no sandbox to wake', cause: 'not-found' });
      }
      const { connectionId } = row.value;
      const claim = await deps.queue.claimWake(threadId, connectionId, rank.value, now());
      if (claim.isErr()) return err({ kind: 'storage', message: claim.error });
      if (claim.value.kind !== 'granted') {
        return err({ kind: 'waiting', message: 'No machine is free for this sandbox yet.' });
      }
      const woken = await deps.control.resume(threadId, options.signal, { placed: true });
      if (woken.isErr() && woken.error.kind === 'refused') {
        await entries.refusedStart(connectionId, woken.error);
        return err({ kind: 'waiting', message: woken.error.message });
      }
      poke(connectionId);
      return woken;
    },

    /**
     * Leave a message with the thread's sleeping sandbox, for when it wakes. It
     * stands in line with what already waits there.
     */
    async leaveMessage(
      threadId: string,
      ownerId: string,
      payload: Pick<SandboxQueuePayload, 'message' | 'others'>,
      options: { fromPerson: boolean },
    ): Promise<Result<void, ProvisionError>> {
      const row = await deps.store.get(threadId);
      if (row.isErr()) return err({ kind: 'storage', message: row.error });
      if (!row.value || row.value.userId !== ownerId) {
        return err({ kind: 'sandbox', message: 'no sandbox to wake', cause: 'not-found' });
      }
      const { connectionId } = row.value;
      await deps.starter.markWaiting(threadId);
      const input = { threadId, connectionId, userId: ownerId, kind: 'wake' as const, payload };
      const queued = await deps.queue.enqueue({ ...input, ...options, now: now() });
      if (queued.isErr()) {
        const error: ProvisionError = { kind: 'storage', message: queued.error };
        await deps.starter.fail(
          { ...input, rank: 0, queuedAt: new Date(now()).toISOString() },
          'wake',
          error,
        );
        return err(error);
      }
      poke(connectionId);
      return ok(undefined);
    },

    /** Stop starting; the line stays for the next server. */
    stop(): void {
      stopped = true;
      for (const cancel of timers.values()) cancel();
      timers.clear();
    },

    /** Settles once nothing it started is running (tests). */
    async settled(): Promise<void> {
      while (entries.active.size > 0 || looking.size > 0 || reclaiming.size > 0) {
        await Promise.all(entries.active.values());
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    },
  };
  return gate;
}

export type SandboxGate = ReturnType<typeof createSandboxGate>;
