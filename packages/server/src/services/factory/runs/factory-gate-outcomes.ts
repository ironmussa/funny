/**
 * @domain subdomain: Issue Factory
 * @domain type: repository
 * @domain layer: infrastructure
 *
 * The one writer and reader of `factory_gate_outcomes` (openspec
 * factory-gate-outcomes, D1-D3): a row per decision a gate makes on a run,
 * resolved once, by compare-and-set, when the run gets past it. No gate reads
 * these rows to decide, and a failed write never changes a run (D4): callers
 * log the error and go on.
 */

import {
  HOLDING_GATE_OUTCOMES,
  readGateOutcome,
  type FactoryGate,
  type FactoryGateOutcome,
  type FactoryGateOutcomeRecord,
} from '@funny/shared/contracts/factory-gate-outcomes';
import { and, asc, eq, gte } from 'drizzle-orm';
import { okAsync, ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryGateOutcomes, factoryRuns, threads } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';
import { metric } from '../../../lib/telemetry.js';
import { resolveGate, type GateEvent } from './factory-gate-resolution.js';
import { storage, type FactoryRunsError } from './factory-runs-model.js';

/** One decision a gate made on a run. */
export interface GateDecision {
  runId: string;
  factoryId: string;
  gate: FactoryGate;
  outcome: FactoryGateOutcome;
  /** The commit it judged, when it judged one. */
  headSha?: string | null;
  /** A short code: why it held or failed. */
  reason?: string | null;
  /** The agent thread that decided; its cost is read now. */
  threadId?: string | null;
  startedAt?: string | null;
}

type Row = typeof factoryGateOutcomes.$inferSelect;

const toRecord = (row: Row): FactoryGateOutcomeRecord | null => readGateOutcome(row);

async function threadCost(threadId: string | null | undefined): Promise<number | null> {
  if (!threadId) return null;
  const [row] = await db
    .select({ cost: threads.cost })
    .from(threads)
    .where(eq(threads.id, threadId))
    .limit(1);
  return row?.cost ?? null;
}

/**
 * Resolve the run's open records `event` gets it past (`resolveGate`), each
 * with a compare-and-set from `open`: a record another writer resolved first
 * is left as it is. The number of records resolved.
 */
export function resolveGateOutcomes(
  runId: string,
  event: GateEvent,
  now: () => Date = () => new Date(),
): ResultAsync<number, FactoryRunsError> {
  return ResultAsync.fromPromise(
    (async () => {
      const open = await db
        .select()
        .from(factoryGateOutcomes)
        .where(and(eq(factoryGateOutcomes.runId, runId), eq(factoryGateOutcomes.state, 'open')));
      let resolved = 0;
      for (const row of open) {
        const record = toRecord(row);
        const resolution = record ? resolveGate(record, event) : null;
        if (!resolution) continue;
        const written = await db
          .update(factoryGateOutcomes)
          .set({ state: 'resolved', resolvedAt: now().toISOString(), ...resolution })
          .where(and(eq(factoryGateOutcomes.id, row.id), eq(factoryGateOutcomes.state, 'open')))
          .returning({ id: factoryGateOutcomes.id });
        resolved += written.length;
      }
      return resolved;
    })(),
    storage,
  );
}

/** The row a decision is written as: a holding one starts `open`, any other is resolved as written. */
async function rowOf(decision: GateDecision, decidedAt: string) {
  const holding = HOLDING_GATE_OUTCOMES.has(decision.outcome);
  return {
    id: crypto.randomUUID(),
    runId: decision.runId,
    factoryId: decision.factoryId,
    gate: decision.gate,
    headSha: decision.headSha ?? null,
    outcome: decision.outcome,
    reason: decision.reason ?? null,
    mode: 'enforce',
    state: holding ? 'open' : 'resolved',
    threadId: decision.threadId ?? null,
    costUsd: await threadCost(decision.threadId),
    startedAt: decision.startedAt ?? null,
    decidedAt,
    resolvedAt: holding ? null : decidedAt,
  };
}

/** Insert a decision's row and read it back. */
async function insertDecision(
  decision: GateDecision,
  decidedAt: string,
): Promise<FactoryGateOutcomeRecord> {
  const [row] = await db
    .insert(factoryGateOutcomes)
    .values(await rowOf(decision, decidedAt))
    .returning();
  metric('factory.gate_outcome', 1, {
    type: 'sum',
    attributes: { gate: decision.gate, outcome: decision.outcome },
  });
  const record = toRecord(row);
  if (!record) throw new Error(`gate outcome ${row.id} was stored unreadable`);
  return record;
}

/**
 * Record one gate decision (mode `enforce`). A holding outcome starts `open`;
 * a pass or a waiver is resolved as it is written, and first gets the run past
 * the same gate's earlier open records (`passed`).
 */
export function recordGateOutcome(
  decision: GateDecision,
  now: () => Date = () => new Date(),
): ResultAsync<FactoryGateOutcomeRecord, FactoryRunsError> {
  const decidedAt = now().toISOString();
  // A pass (or a waiver) first gets the run past the same gate's open records.
  const passed = HOLDING_GATE_OUTCOMES.has(decision.outcome)
    ? okAsync(0)
    : resolveGateOutcomes(
        decision.runId,
        { kind: 'passed', gate: decision.gate, sha: decision.headSha ?? null },
        now,
      );
  return passed.andThen(() =>
    ResultAsync.fromPromise(insertDecision(decision, decidedAt), storage),
  );
}

/** A factory's records decided at or after `since`, oldest first. */
export function readGateOutcomes(
  factoryId: string,
  since: string,
): ResultAsync<FactoryGateOutcomeRecord[], FactoryRunsError> {
  return ResultAsync.fromPromise(
    db
      .select()
      .from(factoryGateOutcomes)
      .where(
        and(
          eq(factoryGateOutcomes.factoryId, factoryId),
          gte(factoryGateOutcomes.decidedAt, since),
        ),
      )
      .orderBy(asc(factoryGateOutcomes.decidedAt)),
    storage,
  ).map((rows) => rows.flatMap((row) => toRecord(row) ?? []));
}

/**
 * Record a decision and never fail the caller (D4): a write error is logged.
 * What every gate site calls.
 */
export async function noteGateOutcome(decision: GateDecision): Promise<void> {
  const written = await recordGateOutcome(decision);
  if (written.isErr()) {
    log.error('Issue factory could not record a gate outcome', {
      namespace: 'factory',
      runId: decision.runId,
      gate: decision.gate,
      error: written.error.message,
    });
  }
}

/** Resolve on `event` and never fail the caller (D4). */
export async function noteGateResolution(runId: string, event: GateEvent): Promise<void> {
  const resolved = await resolveGateOutcomes(runId, event);
  if (resolved.isErr()) {
    log.error('Issue factory could not resolve gate outcomes', {
      namespace: 'factory',
      runId,
      event: event.kind,
      error: resolved.error.message,
    });
  }
}

/**
 * A queued run starts waiting on other runs' files (admission): one open
 * `admission` record per wait, so the watcher setting the same reason again
 * at every poll records nothing new. Resolved when the run is admitted.
 */
export async function noteAdmissionWait(runId: string, reason: string): Promise<void> {
  const open = await db
    .select({ id: factoryGateOutcomes.id })
    .from(factoryGateOutcomes)
    .where(
      and(
        eq(factoryGateOutcomes.runId, runId),
        eq(factoryGateOutcomes.gate, 'admission'),
        eq(factoryGateOutcomes.state, 'open'),
      ),
    )
    .limit(1);
  if (open.length > 0) return;
  const [run] = await db
    .select({ factoryId: factoryRuns.factoryId })
    .from(factoryRuns)
    .where(eq(factoryRuns.id, runId))
    .limit(1);
  if (!run) return;
  await noteGateOutcome({
    runId,
    factoryId: run.factoryId,
    gate: 'admission',
    outcome: 'hold',
    reason,
  });
}
