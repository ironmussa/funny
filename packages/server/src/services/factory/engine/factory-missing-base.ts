/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * A base branch that no longer exists on GitHub (issue #604). The factory
 * warns while its configured "merge into" branch is gone (`missingOwnBase`).
 * A retried run whose stored base is gone and that follows the factory's base
 * (`followsFactoryBase`: not a lane's branch, nor one its send chose) moves to
 * the factory's current base before it reopens, so fixing the setting and
 * retrying is enough. A base that exists, or one GitHub could not be read
 * for, is kept.
 */

import { factoryBaseMissingText } from '@funny/shared/contracts/factory';

import { log } from '../../../lib/logger.js';
import { queuePauseOf } from '../admission/index.js';
import {
  type createFactoryRunsRepository,
  followsFactoryBase,
  type FactoryRunView,
} from '../runs/index.js';
import { getWatchedFactory, type WatchedFactory } from '../settings/index.js';
import { accountLimitBlockedReason } from './factory-account-limit.js';
import { usageHoldReason } from './factory-account-usage.js';
import { ciLimitBlockedReason } from './factory-ci-limit.js';
import type { FactoryEngine, FactoryWatcherContext, TickHolds } from './factory-watcher-state.js';

/** What the move writes through: a compare-and-set on the stored base. */
type RetryBaseRuns = Pick<ReturnType<typeof createFactoryRunsRepository>, 'replaceBase'>;

/** Move `run` off a stored base that is gone, to the factory's current one; the base it runs on. */
export async function moveOffMissingBase(
  engine: Pick<FactoryEngine, 'github' | 'checkTarget'>,
  runs: RetryBaseRuns,
  run: Pick<FactoryRunView, 'id' | 'factoryId' | 'baseBranch' | 'lane' | 'requestedRoute'>,
): Promise<string | null> {
  const stored = run.baseBranch;
  const github = engine.github();
  if (!stored || !followsFactoryBase(run) || !github?.branchExists) return stored;
  const factory = await getWatchedFactory(run.factoryId);
  if (!factory) return stored;
  const target = await engine.checkTarget(factory);
  if (!target || 'reason' in target) return stored;
  const reader = { repo: target.repo, ownerId: factory.userId, projectId: factory.projectId };
  const exists = await github.branchExists(reader, stored);
  if (exists.isErr() || exists.value) return stored;
  // The reader carries no run base: this is the factory's "merge into" now.
  const current = await github.defaultBranch(reader);
  if (current.isErr() || current.value === stored) return stored;
  const there = await github.branchExists(reader, current.value);
  if (there.isOk() && !there.value) return stored;
  const moved = await runs.replaceBase(run.id, stored, current.value);
  if (moved.isErr()) return stored;
  log.info('Issue factory moved a retried run off a base branch that no longer exists', {
    namespace: 'factory',
    runId: run.id,
    from: stored,
    to: current.value,
  });
  return current.value;
}

/**
 * Why the factory warns while its configured "merge into" branch is gone from
 * GitHub (issue #604), or null: it exists, it is not set (the repository's
 * default), or GitHub could not be read. Its runs are held at admission.
 */
async function missingOwnBase(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
): Promise<string | null> {
  const branch = factory.baseBranch;
  const branchExists = w.deps.github.branchExists;
  if (!branch || !branchExists) return null;
  const exists = await branchExists(
    { repo, ownerId: factory.userId, projectId: factory.projectId },
    branch,
  );
  if (exists.isErr() || exists.value) return null;
  return `The factory's ${factoryBaseMissingText(branch)}: change it in the factory settings. Runs wait until then.`;
}

/**
 * Why the factory cannot make progress this tick, or null: an incident on its
 * own base branch first, then its enabler's account usage limit, then GitHub
 * not running the repository's CI, then the account's usage at the factory's
 * threshold (null for a paused factory), else that branch being gone from GitHub.
 */
export async function factoryBlockedReason(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  holds: TickHolds,
): Promise<string | null> {
  if (holds.ownIncident) return holds.ownIncident;
  // A paused factory starts nothing anyway: GitHub's limit is not what holds it.
  const ciLimit = factory.enabled ? holds.ciLimit : null;
  const { accountPause: accountLimit, usageHold } = holds;
  const pause = queuePauseOf({ accountLimit, ciLimit, usageHold });
  if (pause?.kind === 'account-limit') return accountLimitBlockedReason(pause);
  if (pause?.kind === 'ci-limit') return ciLimitBlockedReason(pause.limit);
  if (usageHold) return usageHoldReason(usageHold);
  return missingOwnBase(w, factory, repo);
}
