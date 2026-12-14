/**
 * What the server reads besides the stored runs to say what each one waits
 * for (`factoryRunActiveWait`, openspec factory-run-waits): which runs
 * are queued for their repository's merge lane and which run holds it, and
 * which factories merge high-risk changes by themselves. A reader's look:
 * it never changes a lease, and a failed read leaves the waits unknown.
 */

import { parseSlotHolder } from '@funny/pipelines';
import type { FactoryRunWaitContext } from '@funny/shared/contracts/factory-run-waits';
import { errorMessage } from '@funny/shared/errors';
import { inArray } from 'drizzle-orm';
import { ResultAsync } from 'neverthrow';

import { db } from '../../../db/index.js';
import { factoryRuns, factorySettings } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';
import { groupsWithPrefix, type GroupsSnapshot } from '../../workflow-engine/lease-store.js';
import { isMergeLane, MERGE_LANE_PREFIX } from '../flow/index.js';
import type { FactoryRunView } from '../runs/index.js';

/** The flow node that takes the merge lane. */
const MERGE_NODE = 'merge';

/** What a run's wait is decided with, by run id; a run without an entry has none known. */
export type FactoryRunWaitFacts = ReadonlyMap<string, FactoryRunWaitContext>;

export const NO_FACTORY_RUN_WAIT_FACTS: FactoryRunWaitFacts = new Map();

/** The runs that may be waiting for the merge lane: in flight at `merge`. */
const atMerge = (run: Pick<FactoryRunView, 'currentStep' | 'completedAt'>) =>
  run.currentStep === MERGE_NODE && run.completedAt === null;

/**
 * Each candidate run queued on its own for a merge lane (not gathered into a
 * running batch, which merges it), with the run id holding that lane, or null
 * when the lane's holder is not a run (a lane's sync) or it is free.
 */
export function laneWaitsOf(
  snapshot: GroupsSnapshot,
  candidates: ReadonlySet<string>,
): Map<string, string | null> {
  const holderOfGroup = new Map<string, string | null>();
  for (const lease of snapshot.leases) {
    if (!isMergeLane(lease.group)) continue;
    const held = parseSlotHolder(lease.holder);
    holderOfGroup.set(lease.group, held?.runId ?? null);
  }
  const waits = new Map<string, string | null>();
  for (const waiter of snapshot.waiters) {
    const asking = parseSlotHolder(waiter.holder);
    if (!asking || asking.nodeId !== MERGE_NODE || waiter.leader !== null) continue;
    if (!candidates.has(asking.runId) || !isMergeLane(waiter.group)) continue;
    waits.set(asking.runId, holderOfGroup.get(waiter.group) ?? null);
  }
  return waits;
}

/** The issue number of each run id, from the list first, then the database. */
async function issuesOf(
  runIds: readonly string[],
  listed: ReadonlyMap<string, FactoryRunView>,
): Promise<Map<string, number | null>> {
  const issues = new Map<string, number | null>();
  const missing: string[] = [];
  for (const id of runIds) {
    const run = listed.get(id);
    if (run) issues.set(id, run.issueNumber);
    else missing.push(id);
  }
  if (missing.length > 0) {
    const rows = await db
      .select({ id: factoryRuns.id, issueNumber: factoryRuns.issueNumber })
      .from(factoryRuns)
      .where(inArray(factoryRuns.id, missing));
    // A run without an issue stores 0 (`NO_ISSUE`): it has no number to show.
    for (const row of rows) issues.set(row.id, row.issueNumber > 0 ? row.issueNumber : null);
  }
  return issues;
}

/** The factories among `factoryIds` that merge every change, high risk included (`autoMerge: all`). */
async function mergingHighRisk(factoryIds: readonly string[]): Promise<Set<string>> {
  if (factoryIds.length === 0) return new Set();
  const rows = await db
    .select({ id: factorySettings.id, autoMerge: factorySettings.autoMerge })
    .from(factorySettings)
    .where(inArray(factorySettings.id, [...factoryIds]));
  return new Set(rows.filter((row) => row.autoMerge === 'all').map((row) => row.id));
}

/** The facts of `candidates`, read from the database (it may throw). */
async function readFacts(
  runs: readonly FactoryRunView[],
  candidates: readonly FactoryRunView[],
): Promise<FactoryRunWaitFacts> {
  const listed = new Map(runs.map((run) => [run.id, run]));
  const snapshot = await groupsWithPrefix(MERGE_LANE_PREFIX);
  const lanes = laneWaitsOf(snapshot, new Set(candidates.map((run) => run.id)));
  const holders = [...new Set([...lanes.values()].filter((id): id is string => id !== null))];
  const [issues, highRisk] = await Promise.all([
    issuesOf(holders, listed),
    mergingHighRisk([...new Set(candidates.map((run) => run.factoryId))]),
  ]);
  const facts = new Map<string, FactoryRunWaitContext>();
  for (const run of candidates) {
    const holder = lanes.get(run.id);
    facts.set(run.id, {
      mergeLane:
        holder === undefined
          ? null
          : { holderIssue: holder === null ? null : (issues.get(holder) ?? null) },
      mergesHighRisk: highRisk.has(run.factoryId),
    });
  }
  return facts;
}

/**
 * What decides the waits of `runs`: one look at the merge lanes and their
 * factories' settings. A failed read is logged and leaves the waits unknown:
 * a board read never fails for it.
 */
export function readFactoryRunWaitFacts(
  runs: readonly FactoryRunView[],
): Promise<FactoryRunWaitFacts> {
  const candidates = runs.filter(atMerge);
  if (candidates.length === 0) return Promise.resolve(NO_FACTORY_RUN_WAIT_FACTS);
  return ResultAsync.fromPromise(readFacts(runs, candidates), errorMessage)
    .mapErr((error) => {
      log.warn('Issue factory could not read what its runs wait for', {
        namespace: 'factory',
        error,
      });
      return error;
    })
    .unwrapOr(NO_FACTORY_RUN_WAIT_FACTS);
}
