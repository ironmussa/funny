/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * What a merge durability check reads on GitHub (openspec
 * factory-outcomes-over-time, D6): an issue's or pull request's timeline, and
 * a branch's commits since a time. Reads only.
 */

import type { GithubCallError, RepoGithub } from '@funny/core/github-app';
import type { ResultAsync } from 'neverthrow';

import type { BranchCommit, IssueActivity } from '../host/index.js';

/** The fields of a GitHub issue timeline event the durability check reads. */
interface TimelineEvent {
  event?: string;
  created_at?: string;
  source?: {
    type?: string;
    issue?: { number?: number; created_at?: string; pull_request?: unknown } | null;
  } | null;
}

/**
 * An issue's activity after `since` from its timeline: the first reopening,
 * and the issues (a source without `pull_request`) opened after `since` that
 * reference it, each once.
 */
function activityOf(events: readonly TimelineEvent[], since: string): IssueActivity {
  const sinceMs = Date.parse(since);
  const after = (time: string | undefined): time is string =>
    Boolean(time) && Date.parse(time!) > sinceMs;
  const reopened = events
    .flatMap((event) =>
      event.event === 'reopened' && after(event.created_at) ? [event.created_at] : [],
    )
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const referencedBy = new Map<number, string>();
  for (const event of events) {
    if (event.event !== 'cross-referenced') continue;
    const source = event.source?.issue;
    if (!source?.number || source.pull_request || !after(source.created_at)) continue;
    referencedBy.set(source.number, source.created_at);
  }
  return {
    reopenedAt: reopened[0] ?? null,
    referencedBy: [...referencedBy].map(([issueNumber, createdAt]) => ({ issueNumber, createdAt })),
  };
}

export function createDurabilityReads(repo: string, github: RepoGithub) {
  return {
    /**
     * What happened to issue or pull request `number` after `since`, from its
     * timeline: the first `reopened` event after it, and the
     * `cross-referenced` events whose source is an issue (not a pull request)
     * opened after it. Reads the first 100 events.
     */
    activitySince(number: number, since: string): ResultAsync<IssueActivity, GithubCallError> {
      return github
        .json<TimelineEvent[]>(repo, 'GET', `/repos/${repo}/issues/${number}/timeline?per_page=100`)
        .map((events) => activityOf(events, since));
    },

    /** The commits on `branch` after `since`, newest first (the first 100). */
    commitsSince(branch: string, since: string): ResultAsync<BranchCommit[], GithubCallError> {
      const query = `sha=${encodeURIComponent(branch)}&since=${encodeURIComponent(since)}&per_page=100`;
      return github
        .json<
          Array<{
            sha: string;
            commit?: { message?: string; committer?: { date?: string } | null };
          }>
        >(repo, 'GET', `/repos/${repo}/commits?${query}`)
        .map((commits) =>
          commits.map((commit) => ({
            sha: commit.sha,
            message: commit.commit?.message ?? '',
            committedAt: commit.commit?.committer?.date ?? '',
          })),
        );
    },
  };
}
