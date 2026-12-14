/**
 * Recognize a pull request that GitHub squash-merged, from the commit alone.
 *
 * Git has no marker for a squash: the result is an ordinary one-parent commit.
 * GitHub's "Squash and merge" leaves three traces, which together are reliable:
 *
 * - the subject ends with the pull request number, `Title (#576)`;
 * - the committer is GitHub (`noreply@github.com`), whoever the author is;
 * - when the pull request had several commits, the body lists their subjects,
 *   one per line starting with `* `. A one-commit pull request has no list
 *   (GitHub uses that commit's own message), so the list is not required.
 *
 * That one commit's message may hold a bullet list of its own, so the body's
 * `* ` lines count as the pull request's commits only in GitHub's shape: two or
 * more, never on adjacent lines (GitHub puts a blank line, or the commit's
 * body, between them). A hand-written list has its items on adjacent lines.
 */

/** A commit GitHub made by squash-merging a pull request. */
export interface GitSquashInfo {
  /** The pull request number from the `(#N)` suffix. */
  pullRequest: number;
  /** The subject without its `(#N)` suffix. */
  title: string;
  /**
   * Subjects of the pull request's commits, from the body's `* ` lines. Empty
   * when GitHub listed none (a one-commit pull request) or the lines are not in
   * GitHub's shape (see {@link squashedCommits}).
   */
  commits: string[];
}

const GITHUB_COMMITTER_EMAIL = 'noreply@github.com';
const PULL_REQUEST_SUFFIX_RE = /^(.*\S)\s+\(#(\d+)\)$/;
const SQUASHED_COMMIT_LINE_RE = /^\* (.+)$/;

interface SquashCandidate {
  message: string;
  body: string;
  committerEmail: string;
  parentHashes: readonly string[];
}

/** The squash-merge facts of a commit, or null when it is not one. */
export function detectSquashCommit(commit: SquashCandidate): GitSquashInfo | null {
  // A merge commit has its own marker (two parents); a root has nothing squashed.
  if (commit.parentHashes.length !== 1) return null;
  if (commit.committerEmail.trim().toLowerCase() !== GITHUB_COMMITTER_EMAIL) return null;
  const suffix = PULL_REQUEST_SUFFIX_RE.exec(commit.message.trim());
  if (!suffix) return null;
  return {
    pullRequest: Number(suffix[2]),
    title: suffix[1],
    commits: squashedCommits(commit.body),
  };
}

/** The squashed commits' subjects GitHub listed in the body, or none. */
function squashedCommits(body: string): string[] {
  const bullets = body.split('\n').flatMap((line, index) => {
    const subject = SQUASHED_COMMIT_LINE_RE.exec(line.trimEnd())?.[1]?.trim();
    return subject ? [{ index, subject }] : [];
  });
  if (bullets.length < 2) return [];
  const adjacent = bullets.some((bullet, i) => i > 0 && bullet.index === bullets[i - 1].index + 1);
  return adjacent ? [] : bullets.map((bullet) => bullet.subject);
}
