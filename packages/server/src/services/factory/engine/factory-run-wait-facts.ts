/**
 * What the server reads besides the stored runs to say what each one waits
 * for (`factoryRunActiveWait`, openspec factory-run-waits): which runs are
 * queued for their repository's merge lane and which run holds it. A reader's
 * look: it never changes a lease, and a failed read leaves the waits unknown
 * (logged, counted, its span marked as an error).
 */

import { parseSlotHolder } from '@funny/pipelines';
import { MERGE_STAGE } from '@funny/shared/contracts/factory';
import type { FactoryRunWaitContext } from '@funny/shared/contracts/factory-run-waits';
import { errorMessage } from '@funny/shared/errors';
import { okAsync, ResultAsync } from 'neverthrow';

import { log } from '../../../lib/logger.js';
import { metric, startSpan } from '../../../lib/telemetry.js';
import { groupsWithPrefix, type GroupsSnapshot } from '../../workflow-engine/lease-store.js';
import { isMergeLane, MERGE_LANE_PREFIX } from '../flow/index.js';
import { createFactoryRunsRepository, type FactoryRunView } from '../runs/index.js';

/** What a run's wait is decided with, by run id; a run without an entry has none known. */
export type FactoryRunWaitFacts = ReadonlyMap<string, FactoryRunWaitContext>;

export const NO_FACTORY_RUN_WAIT_FACTS: FactoryRunWaitFacts = new Map();

/** The runs that may be waiting for the merge lane: in flight at `merge`. */
const atMerge = (run: Pick<FactoryRunView, 'currentStep' | 'completedAt'>) =>
  run.currentStep === MERGE_STAGE && run.completedAt === null;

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
    holderOfGroup.set(lease.group, parseSlotHolder(lease.holder)?.runId ?? null);
  }
  const waits = new Map<string, string | null>();
  for (const waiter of snapshot.waiters) {
    const asking = parseSlotHolder(waiter.holder);
    if (!asking || asking.nodeId !== MERGE_STAGE || waiter.leader !== null) continue;
    if (!candidates.has(asking.runId) || !isMergeLane(waiter.group)) continue;
    waits.set(asking.runId, holderOfGroup.get(waiter.group) ?? null);
  }
  return waits;
}

/** The issue number of each run id, from the list first, then the runs module. */
function issuesOf(
  runIds: readonly string[],
  listed: ReadonlyMap<string, FactoryRunView>,
): ResultAsync<Map<string, number | null>, string> {
  const known = new Map<string, number | null>();
  const missing: string[] = [];
  for (const id of runIds) {
    const run = listed.get(id);
    if (run) known.set(id, run.issueNumber);
    else missing.push(id);
  }
  if (missing.length === 0) return okAsync(known);
  return createFactoryRunsRepository()
    .issueNumbers(missing)
    .map((read) => new Map([...known, ...read]))
    .mapErr((error) => error.message);
}

/** The facts of `candidates`: one look at the live merge-lane leases and waiters. */
function readFacts(
  runs: readonly FactoryRunView[],
  candidates: readonly FactoryRunView[],
): ResultAsync<FactoryRunWaitFacts, string> {
  const listed = new Map(runs.map((run) => [run.id, run]));
  return ResultAsync.fromPromise(groupsWithPrefix(MERGE_LANE_PREFIX), errorMessage).andThen(
    (snapshot) => {
      const lanes = laneWaitsOf(snapshot, new Set(candidates.map((run) => run.id)));
      const holders = [...new Set([...lanes.values()].filter((id): id is string => id !== null))];
      return issuesOf(holders, listed).map((issues) => {
        const facts = new Map<string, FactoryRunWaitContext>();
        for (const run of candidates) {
          const holder = lanes.get(run.id);
          facts.set(run.id, {
            mergeLane:
              holder === undefined
                ? null
                : { holderIssue: holder === null ? null : (issues.get(holder) ?? null) },
          });
        }
        return facts;
      });
    },
  );
}

/**
 * What decides the waits of `runs`. A failed read is logged and counted
 * (`factory.run_waits.read_failed`) and leaves the waits unknown: a board
 * read never fails for it.
 */
export function readFactoryRunWaitFacts(
  runs: readonly FactoryRunView[],
): Promise<FactoryRunWaitFacts> {
  const candidates = runs.filter(atMerge);
  if (candidates.length === 0) return Promise.resolve(NO_FACTORY_RUN_WAIT_FACTS);
  const span = startSpan('factory.run_waits.read', {
    attributes: { runs: runs.length, candidates: candidates.length },
  });
  return readFacts(runs, candidates)
    .map((facts) => {
      span.end('ok');
      return facts;
    })
    .mapErr((error) => {
      span.end('error', error);
      metric('factory.run_waits.read_failed', 1, { unit: '1' });
      log.warn('Issue factory could not read what its runs wait for', {
        namespace: 'factory',
        error,
      });
      return error;
    })
    .unwrapOr(NO_FACTORY_RUN_WAIT_FACTS);
}
