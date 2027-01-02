/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * Wakes an orchestrator with what happened to the threads it started (openspec
 * orchestrator-crew-wake, D4 to D6). A status write asks for an early pass over
 * its crew; a periodic sweep finds what a restart or a lost signal missed. A
 * pass decides from the stored rows alone, so either may run at any time and in
 * several server processes: the claim lets one deliver.
 */
import { scheduleRepeating, scheduleTask } from '@funny/shared/async';
import type { Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { deliverClaimedWake } from '../server-wakes.js';
import { crewWakeText, readCrewEvents, takesCrewWake } from './crew-events.js';
import type { Crew, CrewStore, CrewStoreError } from './crew-store.js';

const NS = 'crew-wake';
const SWEEP_MS = 30_000;
/** How long an ending waits for its siblings', and how long any pass waits for the write that asked. */
const DELAYS = { group: 10_000, soon: 500 };
/** Statuses that ask for a decision now. */
const URGENT = new Set(['failed', 'waiting']);

export interface CrewWakeDeps {
  store: CrewStore;
  /** Whether work may start for this account, and in this project, with nobody asking. */
  mayStartWork: (userId: string, projectId: string | null) => Promise<boolean>;
  /** Sends the wake to the thread on its owner's runner. */
  deliver: (userId: string, threadId: string, content: string) => Promise<Result<void, string>>;
  now?: () => number;
  delays?: { group: number; soon: number };
}

/** What a pass did with a crew. */
export type CrewPassOutcome = 'quiet' | 'waits' | 'delivered' | 'lost' | 'failed';

export function createCrewWakes(deps: CrewWakeDeps) {
  const now = deps.now ?? Date.now;
  const delays = deps.delays ?? DELAYS;
  /** The early pass each crew waits for. */
  const pending = new Map<string, { at: number; cancel: () => void }>();
  /** Crews whose last delivery failed: an offline runner is logged once, not at each sweep. */
  const failing = new Set<string>();

  const logStorage = (error: CrewStoreError) =>
    log.warn('Crew wake could not read or write its crew', {
      namespace: NS,
      error: error.message,
    });

  async function deliver(crew: Crew, reading: ReturnType<typeof readCrewEvents>) {
    const { id, userId } = crew.orchestrator;
    const outcome = await deliverClaimedWake({
      claim: () => deps.store.claim(id, crew.version, reading.seen),
      send: ({ wakesLeft }) => deps.deliver(userId, id, crewWakeText(reading.events, wakesLeft)),
      putBack: () => deps.store.putBack(id, crew.version, crew.seen).mapErr(logStorage),
    });
    if (outcome.kind === 'failed') {
      if (!failing.has(id)) {
        log.warn('Crew wake was not delivered; it is tried again', {
          namespace: NS,
          threadId: id,
          error: outcome.error,
        });
      }
      failing.add(id);
    } else {
      failing.delete(id);
    }
    if (outcome.kind === 'delivered') {
      metric('crew.wake.delivered', 1, { unit: '1' });
      log.info('Crew wake delivered', {
        namespace: NS,
        threadId: id,
        events: reading.events.length,
      });
    }
    return outcome.kind;
  }

  async function passOver(crew: Crew): Promise<CrewPassOutcome> {
    const { orchestrator, seen, version } = crew;
    const reading = readCrewEvents(crew.children, seen, now());
    if (reading.events.length === 0) {
      // Nothing to say: note what the children are now, so a later change is seen.
      if (!Bun.deepEquals(reading.seen, seen)) {
        await deps.store.note(orchestrator.id, version, reading.seen).mapErr(logStorage);
      }
      return 'quiet';
    }
    if (crew.wakesLeft <= 0 || !takesCrewWake(orchestrator, now())) return 'waits';
    if (!(await deps.mayStartWork(orchestrator.userId, orchestrator.projectId))) return 'waits';
    return deliver(crew, reading);
  }

  /** One pass over one crew. */
  async function pass(threadId: string): Promise<CrewPassOutcome> {
    const [crew] = await deps.store.read([threadId]).mapErr(logStorage).unwrapOr([]);
    return crew ? passOver(crew) : 'quiet';
  }

  /** One pass over every crew but those an early pass is about to read. */
  async function sweep(): Promise<void> {
    const crews = await deps.store.read().mapErr(logStorage).unwrapOr([]);
    for (const crew of crews) {
      if (!pending.has(crew.orchestrator.id)) await passOver(crew);
    }
  }

  function passIn(threadId: string, delay: number, urgent: boolean): void {
    const at = now() + delay;
    const waiting = pending.get(threadId);
    // Only what is urgent cuts short the time an ending waits for its siblings.
    if (waiting && (!urgent || waiting.at <= at)) return;
    waiting?.cancel();
    const task = scheduleTask(
      async () => {
        pending.delete(threadId);
        await pass(threadId);
      },
      delay,
      { unref: true },
    );
    task.done.catch((error) =>
      log.warn('Crew wake pass failed', { namespace: NS, threadId, error: String(error) }),
    );
    pending.set(threadId, { at, cancel: task.cancel });
  }

  return {
    pass,
    sweep,
    /** A thread's status is being written: an early pass over the crews it matters to. */
    async statusWritten(threadId: string, status: string): Promise<void> {
      const crewIds = await deps.store.crewIdsOf(threadId).mapErr(logStorage).unwrapOr([]);
      const urgent = URGENT.has(status);
      const ended = status === 'completed' || status === 'stopped';
      for (const crewId of crewIds) {
        const grouped = ended && crewId !== threadId;
        passIn(crewId, grouped ? delays.group : delays.soon, urgent);
      }
    },
    /** Starts the periodic sweep; the answer stops it and the early passes. */
    start(): () => void {
      const sweeps = scheduleRepeating(sweep, SWEEP_MS, {
        unref: true,
        onError: (error) =>
          log.warn('Crew wake sweep failed', { namespace: NS, error: String(error) }),
      });
      return () => {
        sweeps.stop();
        for (const { cancel } of pending.values()) cancel();
        pending.clear();
      };
    },
  };
}
