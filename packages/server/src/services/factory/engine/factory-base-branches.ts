/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * The watcher's look at the base branches (change factory-lanes, D6; openspec
 * factory-flaky-base-recheck): the sentinel over the factory's host, then the
 * issues of the flaky tests it found.
 */

import { err, ok } from 'neverthrow';

import { serverActivities } from '../../activities/server-activities.js';
import { sendPush } from '../../web-push.js';
import type { FactoryRepoReader } from '../host/index.js';
import { createRoleRunner } from '../role-runner/index.js';
import {
  createFactoryIncidentsRepository,
  createFactorySentinel,
  reportFlakyTests,
  type SentinelDeps,
} from '../roles/index.js';
import type { WatchedFactory } from '../settings/index.js';
import { sentinelRoleThreads } from './factory-role-threads.js';
import {
  stageAgentOf,
  type FactoryWatcherContext,
  type LaunchMode,
} from './factory-watcher-state.js';

/**
 * The sentinel's look at every base branch with a recent factory merge or open
 * incident for this tick (change factory-lanes, D6): maps each broken base
 * branch to its incident reason.
 */
export async function superviseBases(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
  mode: LaunchMode,
): Promise<Map<string, string>> {
  const d = w.deps;
  const reader = { repo, ownerId: factory.userId, projectId: factory.projectId };
  const sentinel = createFactorySentinel(
    {
      incidents: d.incidents ?? createFactoryIncidentsRepository(),
      agent: () => stageAgentOf(d, factory, 'sentinel'),
      recentMerges: async (ofRepo, since) => {
        const merged = await w.runs.mergedSince(ofRepo, since);
        if (merged.isErr()) return [];
        return merged.value.flatMap((run) =>
          run.prUrl && run.issueNumber !== null
            ? [
                {
                  issueNumber: run.issueNumber,
                  prUrl: run.prUrl,
                  mergedAt: run.completedAt ?? run.startedAt,
                  userId: run.userId,
                  baseBranch: run.baseBranch,
                },
              ]
            : [],
        );
      },
      defaultBranch: async () => {
        const branch = await d.github.defaultBranch(reader);
        return branch.isOk() ? branch.value : null;
      },
      branchState: async (branch) => {
        return (await d.github.branchState(reader, branch)).mapErr((error) => error.kind);
      },
      // Unreadable: not now.
      mayWrite: async () => (await d.github.mayWrite(reader)).unwrapOr(false),
      recheck: recheckOf(w, factory, reader),
      mergeState: async (prNumber) => {
        const state = await d.github.mergeCommitState(reader, prNumber);
        return state.isOk() ? state.value : null;
      },
      cleared: clearedRedCommits,
      roles: createRoleRunner(sentinelRoleThreads(d, factory)),
      revert: async (prNumber, text) => {
        const reverted = await d.github.revertPullRequest(reader, prNumber, text);
        return reverted.isOk() ? ok({ url: reverted.value.url }) : err(reverted.error);
      },
      notify: d.notify ?? sendPush,
      mode,
    },
    factory,
    repo,
  );
  const paused = await sentinel.superviseBases();
  await reportFlakyTests(
    { issues: d.github, activities: d.activities ?? serverActivities },
    reader,
    factory.id,
  );
  return paused;
}

/** How the sentinel runs a red commit's failed checks again, or undefined on a host that cannot. */
function recheckOf(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  reader: FactoryRepoReader & { projectId: string },
): SentinelDeps['recheck'] {
  const { github, activities = serverActivities } = w.deps;
  const { passedElsewhere, rerunFailedChecks } = github;
  if (!rerunFailedChecks) return undefined;
  return {
    passedElsewhere: async (sha, checks) =>
      passedElsewhere ? passedElsewhere(reader, sha, checks) : ok([]),
    rerun: async (checks) => rerunFailedChecks(reader, checks),
    record: ({ branch, sha, checks }) =>
      activities.recordServerActivity(
        {
          kind: 'factory.base_recheck',
          userId: factory.userId,
          projectId: factory.projectId,
          title: `Ran the failed checks of ${branch} again`,
          input: { branch, sha, checks: checks.map((name) => name.slice(0, 256)).slice(0, 20) },
          origin: 'system',
        },
        { ok: true, effects: [] },
      ),
  };
}

/**
 * Red base commits the sentinel found were no factory merge's, kept so a tick
 * does not read the same merge commits again. Bounded: the oldest go first.
 */
const clearedRedCommits = new (class extends Set<string> {
  override add(key: string): this {
    if (this.size >= 500) {
      // SAFETY: size >= 500 just held, so the iterator's first step yields a stored key.
      this.delete(this.values().next().value as string);
    }
    return super.add(key);
  }
})();
