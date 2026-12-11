/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Leakage prevention for benchmark trials (openspec factory-definition-and-measurement, D7):
 * drops any issue comment written at or after the original run started so a
 * later comment linking the merged PR cannot leak the solution to the trial.
 */

export interface BenchmarkIssueComment {
  author: string;
  body: string;
  createdAt: string;
}

/** Return only comments strictly older than `originalRunStartedAtIso`. */
export function filterIssueCommentsBeforeRun(
  comments: readonly BenchmarkIssueComment[],
  originalRunStartedAtIso: string | null,
): BenchmarkIssueComment[] {
  if (!originalRunStartedAtIso) return [...comments];
  const cutoffMs = Date.parse(originalRunStartedAtIso);
  if (Number.isNaN(cutoffMs)) return [...comments];
  return comments.filter((comment) => {
    const createdMs = Date.parse(comment.createdAt);
    return !Number.isNaN(createdMs) && createdMs < cutoffMs;
  });
}

/** Build the leak-free issue text given to a benchmark trial's implementing agent. */
export function buildTrialIssuePrompt(
  issueTitle: string,
  issueBody: string,
  comments: readonly BenchmarkIssueComment[],
  originalRunStartedAtIso: string | null,
): string {
  const kept = filterIssueCommentsBeforeRun(comments, originalRunStartedAtIso);
  const parts = [`# ${issueTitle}`, '', issueBody.trim()];
  if (kept.length > 0) {
    parts.push('', '## Comments');
    for (const c of kept) {
      parts.push('', `**${c.author}** (${c.createdAt}):`, c.body.trim());
    }
  }
  return parts.join('\n').trim();
}
