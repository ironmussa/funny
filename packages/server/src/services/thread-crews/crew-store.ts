/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The stored side of an orchestrator's crew wake (openspec
 * orchestrator-crew-wake, D4): one row per orchestrator in `thread_crews`, the
 * only writer. Who is in the crew is read from `threads` (D1). Every write of
 * `seen` is a compare-and-set on `version`:
 *
 * | From                | Event                    | To                            |
 * |---------------------|--------------------------|-------------------------------|
 * | (none)              | it starts a thread       | version 0, every wake         |
 * | version v, n wakes  | no event, states changed | version v + 1, n wakes        |
 * | version v, n > 0    | a wake is claimed        | version v + 1, n - 1 wakes    |
 * | version v + 1       | its delivery failed      | version v + 2, one wake more  |
 * | any                 | its owner writes         | same version, every wake      |
 */
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { storedToolPolicyId } from '@funny/shared/tool-policy';
import { and, eq, gt, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../db/index.js';
import { threadCrews, threads } from '../../db/schema.js';
import { MAX_CREW_WAKES, readCrewEvents, type CrewThreadState } from './crew-events.js';

export type CrewStoreError = { kind: 'storage'; message: string };
type Seen = Record<string, string>;

/** An orchestrator with its crew's row and its children, as a pass reads them. */
export interface Crew {
  orchestrator: CrewThreadState & { userId: string; projectId: string | null };
  children: CrewThreadState[];
  seen: Seen;
  wakesLeft: number;
  version: number;
}

const storage = (cause: unknown): CrewStoreError => ({
  kind: 'storage',
  message: errorMessage(cause),
});
const attempt = <T>(read: () => Promise<T>) => ResultAsync.fromPromise(read(), storage);
const seenSchema = z.record(z.string(), z.string());

const stateColumns = {
  id: threads.id,
  status: threads.status,
  completedAt: threads.completedAt,
  archived: threads.archived,
};
const toState = (row: {
  id: string;
  status: string;
  completedAt: string | null;
  archived: number;
}): CrewThreadState => ({ ...row, archived: row.archived === 1 });

const isChild = eq(threads.source, 'agent-spawn');

async function readCrews(threadIds: readonly string[] | null): Promise<Crew[]> {
  const rows = await db
    .select({
      ...stateColumns,
      userId: threads.userId,
      projectId: threads.projectId,
      seen: threadCrews.seen,
      wakesLeft: threadCrews.wakesLeft,
      version: threadCrews.version,
    })
    .from(threadCrews)
    .innerJoin(threads, eq(threads.id, threadCrews.threadId))
    .where(and(eq(threads.archived, 0), threadIds ? inArray(threads.id, threadIds) : undefined));
  if (rows.length === 0) return [];
  const children = await db
    .select({ ...stateColumns, parentThreadId: threads.parentThreadId })
    .from(threads)
    .innerJoin(threadCrews, eq(threadCrews.threadId, threads.parentThreadId))
    .where(and(isChild, threadIds ? inArray(threads.parentThreadId, threadIds) : undefined));
  const byParent = new Map<string | null, CrewThreadState[]>();
  for (const { parentThreadId, ...child } of children) {
    byParent.set(parentThreadId, [...(byParent.get(parentThreadId) ?? []), toState(child)]);
  }
  return rows.map(({ userId, projectId, seen, wakesLeft, version, ...state }) => {
    const parsed = parseStoredJson(seenSchema, seen, 'crew seen');
    return {
      orchestrator: { ...toState(state), userId, projectId },
      children: byParent.get(state.id) ?? [],
      seen: parsed.ok ? parsed.value : {},
      wakesLeft,
      version,
    };
  });
}

async function addChild(parentThreadId: string, childId: string, now: number): Promise<void> {
  const [parent] = await db
    .select({ toolPolicy: threads.toolPolicy })
    .from(threads)
    .where(eq(threads.id, parentThreadId));
  if (!parent || storedToolPolicyId(parent.toolPolicy) !== 'orchestrator') return;
  // The children from before the crew's row are noted as they are: no wake tells
  // an old ending. The new one is left out, or its ending could be taken for one.
  const earlier = await db
    .select(stateColumns)
    .from(threads)
    .where(and(isChild, eq(threads.parentThreadId, parentThreadId), ne(threads.id, childId)));
  await db
    .insert(threadCrews)
    .values({
      threadId: parentThreadId,
      seen: JSON.stringify(readCrewEvents(earlier.map(toState), {}, now).seen),
      wakesLeft: MAX_CREW_WAKES,
      version: 0,
      createdAt: new Date(now).toISOString(),
    })
    .onConflictDoNothing();
}

async function crewIdsOf(threadId: string): Promise<string[]> {
  const parent = db
    .select({ id: threads.parentThreadId })
    .from(threads)
    .where(and(eq(threads.id, threadId), isChild));
  const rows = await db
    .select({ id: threadCrews.threadId })
    .from(threadCrews)
    .where(or(eq(threadCrews.threadId, threadId), inArray(threadCrews.threadId, parent)));
  return rows.map((row) => row.id);
}

const atVersion = (threadId: string, version: number) =>
  and(eq(threadCrews.threadId, threadId), eq(threadCrews.version, version));

export function createCrewStore() {
  return {
    /** Notes that `parentThreadId` started `childId`; nothing unless the parent is an orchestrator. */
    addChild: (parentThreadId: string, childId: string, now = Date.now()) =>
      attempt(() => addChild(parentThreadId, childId, now)),

    /** The crews `threadId` matters to: its own and its parent's. */
    crewIdsOf: (threadId: string) => attempt(() => crewIdsOf(threadId)),

    /** The crews of orchestrators that are not archived; every one without `threadIds`. */
    read: (threadIds: readonly string[] | null = null) => attempt(() => readCrews(threadIds)),

    /** Notes what the children are now, with no wake. */
    note: (threadId: string, version: number, seen: Seen): ResultAsync<boolean, CrewStoreError> =>
      attempt(() =>
        db
          .update(threadCrews)
          .set({ seen: JSON.stringify(seen), version: version + 1 })
          .where(atVersion(threadId, version))
          .returning({ threadId: threadCrews.threadId }),
      ).map((rows) => rows.length > 0),

    /** Claims a wake: the wakes left after it, or null when another process won or none is left. */
    claim: (
      threadId: string,
      version: number,
      seen: Seen,
    ): ResultAsync<{ wakesLeft: number } | null, CrewStoreError> =>
      attempt(() =>
        db
          .update(threadCrews)
          .set({
            seen: JSON.stringify(seen),
            version: version + 1,
            wakesLeft: sql`${threadCrews.wakesLeft} - 1`,
          })
          .where(and(atVersion(threadId, version), gt(threadCrews.wakesLeft, 0)))
          .returning({ wakesLeft: threadCrews.wakesLeft }),
      ).map(([row]) => row ?? null),

    /** Undoes the claim made at `version`, unless a later write changed the row. */
    putBack: (threadId: string, version: number, seen: Seen): ResultAsync<void, CrewStoreError> =>
      attempt(async () => {
        await db
          .update(threadCrews)
          .set({
            seen: JSON.stringify(seen),
            version: version + 2,
            // The owner may have written meanwhile, which already restored every wake.
            wakesLeft: sql`CASE WHEN ${threadCrews.wakesLeft} < ${MAX_CREW_WAKES} THEN ${threadCrews.wakesLeft} + 1 ELSE ${threadCrews.wakesLeft} END`,
          })
          .where(atVersion(threadId, version + 1));
      }),

    /** The orchestrator's owner wrote: it gets every wake again. */
    restoreWakes: (threadId: string): ResultAsync<void, CrewStoreError> =>
      attempt(async () => {
        await db
          .update(threadCrews)
          .set({ wakesLeft: MAX_CREW_WAKES })
          .where(
            and(eq(threadCrews.threadId, threadId), lt(threadCrews.wakesLeft, MAX_CREW_WAKES)),
          );
      }),
  };
}

export type CrewStore = ReturnType<typeof createCrewStore>;
