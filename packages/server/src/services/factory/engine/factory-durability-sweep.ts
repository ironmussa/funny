/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * The watcher's merge durability check (openspec factory-outcomes-over-time,
 * D5/D6): each tick starts a watch for the factory's merges of the last 14
 * days that have none, then checks the watches that are due, at most once an
 * hour each and once more after their 14 days. One commit listing per branch
 * serves every watched merge of it, and a few merges are read at a time. A host that does not answer leaves the
 * watch `watching` for the next check. A result changes nothing on the run.
 */

import { createConcurrencyLimiter } from '@funny/shared/async';
import { errorMessage } from '@funny/shared/errors';

import { log } from '../../../lib/logger.js';
import { metric } from '../../../lib/telemetry.js';
import {
  createMergeChecksStore,
  signalOf,
  type MergeCheckRow,
  type MergeChecksStore,
  type MergeReadings,
} from '../durability/index.js';
import type {
  BranchCommit,
  CodeHost,
  FactoryRepoReader,
  IssueActivity,
  IssueTracker,
} from '../host/index.js';
import type { FactoryWatcherContext } from './factory-watcher-state.js';
import { enterTickPhase } from './factory-watcher-tick.js';

/** What the check reads of the host. */
export type DurabilityHost = Pick<IssueTracker, 'activitySince'> &
  Pick<CodeHost, 'commitsSince' | 'defaultBranch' | 'mergeCommit'>;

export interface DurabilitySweepDeps {
  host: DurabilityHost;
  store?: MergeChecksStore;
  now?: () => number;
}

/** Merges read from the host at once: one by one, 25 of them held the tick for 20 s. */
const READS_AT_ONCE = 5;

/** What one sweep did, for its log line and its tests. */
export interface DurabilitySweepReport {
  started: number;
  checked: number;
  regressed: number;
  held: number;
  failed: number;
}

/** The commits of each watched branch since its oldest watched merge, or null when unread. */
async function commitsByBranch(
  host: DurabilityHost,
  reader: FactoryRepoReader,
  rows: readonly MergeCheckRow[],
): Promise<Map<string | null, BranchCommit[] | null>> {
  const oldest = new Map<string | null, string>();
  for (const row of rows) {
    const known = oldest.get(row.baseBranch);
    if (!known || Date.parse(row.mergedAt) < Date.parse(known))
      oldest.set(row.baseBranch, row.mergedAt);
  }
  const commits = new Map<string | null, BranchCommit[] | null>();
  for (const [stored, since] of oldest) {
    const branch = stored ?? (await host.defaultBranch(reader)).unwrapOr(null);
    if (!branch) {
      commits.set(stored, null);
      continue;
    }
    const listed = await host.commitsSince(reader, branch, since);
    commits.set(stored, listed.isOk() ? listed.value : null);
  }
  return commits;
}

/** What the host answered for one watched merge, or null when a read failed. */
async function readingsOf(
  host: DurabilityHost,
  reader: FactoryRepoReader,
  row: MergeCheckRow,
  commits: BranchCommit[] | null,
): Promise<MergeReadings | null> {
  if (!commits) return null;
  const issue = await activityOf(host, reader, row.issueNumber, row.mergedAt);
  if (issue === undefined) return null;
  const pullRequest = await activityOf(host, reader, row.prNumber, row.mergedAt);
  if (pullRequest === undefined) return null;
  return { issue, pullRequest, commits };
}

/** The activity of `number` since the merge: null without a number, undefined when unread. */
async function activityOf(
  host: DurabilityHost,
  reader: FactoryRepoReader,
  number: number | null,
  since: string,
): Promise<IssueActivity | null | undefined> {
  if (number === null) return null;
  const activity = await host.activitySince(reader, number, since);
  return activity.isOk() ? activity.value : undefined;
}

/**
 * The watch with its merge commit. The merge step keeps none on the run, and
 * `git revert` names only that commit, so a watch without one reads it from
 * the pull request and keeps it. An unread commit leaves the watch as it is:
 * the other signals are still read, and the next check asks again.
 */
async function withMergeSha(
  host: DurabilityHost,
  store: MergeChecksStore,
  reader: FactoryRepoReader,
  row: MergeCheckRow,
): Promise<MergeCheckRow> {
  if (row.mergeSha || row.prNumber === null || !host.mergeCommit) return row;
  const sha = await host.mergeCommit(reader, row.prNumber);
  if (sha.isErr() || !sha.value) return row;
  await store.noteMergeSha(row.runId, sha.value);
  return { ...row, mergeSha: sha.value };
}

/** Check one due watch: a signal, the end of its 14 days, or an hour on. */
async function checkOne(
  store: MergeChecksStore,
  row: MergeCheckRow,
  readings: MergeReadings | null,
  now: number,
  report: DurabilitySweepReport,
): Promise<void> {
  report.checked += 1;
  if (!readings) {
    report.failed += 1;
    await store.checkLater(row.runId, now);
    return;
  }
  const signal = signalOf(row, readings);
  if (signal) {
    const wrote = await store.finish(row.runId, { state: 'regressed', signal }, now);
    if (wrote.isOk() && wrote.value) {
      report.regressed += 1;
      metric('factory.merge_durability', 1, {
        unit: '1',
        attributes: { result: 'regressed', signal: signal.signal },
      });
    }
    return;
  }
  if (now >= Date.parse(row.watchUntil)) {
    const wrote = await store.finish(row.runId, { state: 'held' }, now);
    if (wrote.isOk() && wrote.value) {
      report.held += 1;
      metric('factory.merge_durability', 1, { unit: '1', attributes: { result: 'held' } });
    }
    return;
  }
  await store.checkLater(row.runId, now);
}

/** One factory's merge durability sweep for this tick. Never throws. */
export async function sweepMergeDurability(
  deps: DurabilitySweepDeps,
  scope: { factoryId: string; reader: FactoryRepoReader },
): Promise<DurabilitySweepReport> {
  const store = deps.store ?? createMergeChecksStore();
  const now = (deps.now ?? Date.now)();
  const report: DurabilitySweepReport = {
    started: 0,
    checked: 0,
    regressed: 0,
    held: 0,
    failed: 0,
  };
  try {
    report.started = (await store.startWatches(scope.factoryId, now)).unwrapOr(0);
    const due = (await store.due(scope.factoryId, now)).unwrapOr([]);
    if (due.length === 0) return report;
    const commits = await commitsByBranch(deps.host, scope.reader, due);
    const limit = createConcurrencyLimiter(READS_AT_ONCE);
    await Promise.all(
      due.map((watched) =>
        limit(async () => {
          const row = await withMergeSha(deps.host, store, scope.reader, watched);
          const branchCommits = commits.get(row.baseBranch) ?? null;
          const readings = await readingsOf(deps.host, scope.reader, row, branchCommits);
          await checkOne(store, row, readings, now, report);
        }),
      ),
    );
    log.info('Issue factory checked merge durability', {
      namespace: 'factory',
      factoryId: scope.factoryId,
      ...report,
    });
  } catch (cause) {
    log.warn('Issue factory merge durability sweep failed', {
      namespace: 'factory',
      factoryId: scope.factoryId,
      error: errorMessage(cause),
    });
  }
  return report;
}

/** The watcher's tick phase: one factory's sweep, read as its enabler. Never acts on a run. */
export function sweepMergeDurabilityOf(
  w: Pick<FactoryWatcherContext, 'tickPhases' | 'deps'>,
  factory: { id: string; userId: string; projectId: string },
  repo: string,
): Promise<DurabilitySweepReport> {
  enterTickPhase(w, factory.id, 'merge durability');
  return sweepMergeDurability(
    { host: w.deps.github },
    {
      factoryId: factory.id,
      reader: { repo, ownerId: factory.userId, projectId: factory.projectId },
    },
  );
}
