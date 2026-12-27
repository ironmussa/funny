/**
 * The queue's pause while GitHub does not run the repository's CI (issue
 * #823): Actions budget, artifact storage, billing. A run of the factory parked
 * at CI by such a limit shows it; new work would be spent up to the same stop,
 * so queued runs wait (`ciLimitWaitFor`) while the runs in flight go on.
 *
 * It is no stored state: each tick works it out from the runs parked now and
 * what the recovery of blocked CI (`factory-watcher-parked.ts`) just read of
 * them, so it ends with the last of them, however that run ended.
 *
 * @domain subdomain: Issue Factory
 * @domain type: app-service
 * @domain layer: application
 */

import { ciBlockedCausesIn, type CiBlockedCause } from '@funny/shared/ci-blocked-cause';

import { log } from '../../../lib/logger.js';
import type { CiLimitPause } from '../admission/index.js';
import { blockedByHostLimit } from '../host/index.js';
import type { FactoryRunView } from '../runs/index.js';
import type { FactoryWatcherContext } from './factory-watcher-state.js';

/**
 * What a tick's look at a parked run says of the queue: it `holds` it, leaves
 * it `free`, or GitHub could not be read for it (`unread`: as it was).
 */
export type CiHold = 'holds' | 'free' | 'unread';

const NO_RUNS: ReadonlySet<string> = new Set();

/**
 * The runs that held the queue at the last tick. A process that has not looked
 * yet (a restart) takes it from the queue: a run that waits for the limit says
 * the pause was on, and any of `candidates` may be why.
 */
async function heldBefore(
  w: Pick<FactoryWatcherContext, 'runs' | 'ciLimits'>,
  factoryId: string,
  candidates: readonly FactoryRunView[],
): Promise<ReadonlySet<string>> {
  const last = w.ciLimits.get(factoryId);
  if (last) return last.runIds;
  const queue = (await w.runs.queue(factoryId)).unwrapOr([]);
  const paused = queue.some((run) => run.waitReason?.kind === 'ci-limit');
  return paused ? new Set(candidates.map((run) => run.id)) : NO_RUNS;
}

/** The pause `parked` calls for after this tick's `looks` at them (a run absent there: unread). */
export async function ciLimitPauseOf(
  w: Pick<FactoryWatcherContext, 'runs' | 'ciLimits'>,
  factoryId: string,
  parked: readonly FactoryRunView[],
  looks: ReadonlyMap<string, CiHold>,
): Promise<CiLimitPause | null> {
  const candidates = parked.filter(
    (run) => run.state === 'waiting_human' && blockedByHostLimit(run.failureReason),
  );
  const unread = candidates.some((run) => (looks.get(run.id) ?? 'unread') === 'unread');
  const before = unread ? await heldBefore(w, factoryId, candidates) : NO_RUNS;
  const holding = candidates.filter((run) => {
    const look = looks.get(run.id) ?? 'unread';
    return look === 'unread' ? before.has(run.id) : look === 'holds';
  });
  // Every limit the holding runs name, once each.
  const causes = ciBlockedCausesIn(holding.map((run) => run.failureReason).join('\n')) ?? [];
  const pause = causes.length > 0 ? { causes } : null;
  const was = w.ciLimits.get(factoryId)?.pause ?? null;
  w.ciLimits.set(factoryId, { runIds: new Set(holding.map((run) => run.id)), pause });
  if (Boolean(was) !== Boolean(pause)) {
    log.info(
      pause
        ? 'Issue factory queue paused: GitHub does not run the repository CI'
        : 'Issue factory queue goes on: no run is parked by a GitHub limit',
      { namespace: 'factory', factoryId, causes, parkedRuns: holding.length },
    );
  }
  return pause;
}

/** Each limit in words, and what lifts it. */
const LIMIT_TEXT: Readonly<Record<CiBlockedCause, { what: string; fix: string }>> = {
  'actions-budget': {
    what: 'the Actions budget is exhausted',
    fix: 'raise the Actions budget',
  },
  'artifact-quota': {
    what: 'the Actions artifact storage is full',
    fix: 'free artifact storage',
  },
  billing: { what: 'there is a billing problem', fix: 'fix the billing problem' },
};

/** Why the factory starts nothing new while GitHub does not run its repository's CI. */
export function ciLimitBlockedReason({ causes }: CiLimitPause): string {
  const what = causes.map((cause) => LIMIT_TEXT[cause].what).join(' and ');
  const fix = causes.map((cause) => LIMIT_TEXT[cause].fix).join(' and ');
  return `GitHub is not running this repository's CI: ${what}. In the repository owner's settings on GitHub, ${fix}. Nothing new starts until then; the queue goes on by itself once the checks run again.`;
}
