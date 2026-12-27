/**
 * Why a CI check could not run that no code change fixes: GitHub's own limits
 * on the repository's owner (Actions budget, artifact storage, billing).
 *
 * The factory's CI reader (`@funny/core/github-app`) finds the cause in a
 * failed check's log or annotations and counts the check as `blocked`, so no
 * fix agent is asked to fix a billing limit. The parked run's reason names the
 * cause with `CI_BLOCKED_CAUSE_TEXT`, which the board reads back with
 * `ciBlockedCausesIn` to label its card. Browser-safe.
 */

export type CiBlockedCause = 'actions-budget' | 'artifact-quota' | 'billing';

/** What GitHub says in a job's log or annotations for each cause (checked in order). */
const CAUSE_PATTERNS: ReadonlyArray<[CiBlockedCause, RegExp]> = [
  [
    'actions-budget',
    /Actions budget is preventing|spending limit (needs to be increased|has been reached|was reached)|job was not started because .*budget/i,
  ],
  ['artifact-quota', /Artifact storage quota has been hit/i],
  [
    'billing',
    /recent account payments have failed|account is locked due to a billing issue|job was not started because .*(billing|payment)/i,
  ],
];

/** The cause GitHub reports in `text` (a job log, annotations), or null. */
export function ciBlockedCauseOf(text: string): CiBlockedCause | null {
  for (const [cause, pattern] of CAUSE_PATTERNS) {
    if (pattern.test(text)) return cause;
  }
  return null;
}

const CI_BLOCKED_CAUSES: readonly CiBlockedCause[] = [
  'actions-budget',
  'artifact-quota',
  'billing',
];

const CAUSE_SEPARATOR = ', ';

/** The causes as a wait's detail lists them; `ciBlockedCausesListed` reads them back. */
export const listCiBlockedCauses = (causes: readonly CiBlockedCause[]): string =>
  causes.join(CAUSE_SEPARATOR);

/** The causes a wait's detail lists (`listCiBlockedCauses`), in a stable order. */
export function ciBlockedCausesListed(detail: string): CiBlockedCause[] {
  const listed = detail.split(CAUSE_SEPARATOR);
  return CI_BLOCKED_CAUSES.filter((cause) => listed.includes(cause));
}

/** How a blocked check's cause is written in the run's reason: stable, the board matches it. */
export const CI_BLOCKED_CAUSE_TEXT: Readonly<Record<CiBlockedCause, string>> = {
  'actions-budget': 'GitHub Actions budget exhausted',
  'artifact-quota': 'GitHub Actions artifact storage full',
  billing: 'GitHub billing problem',
};

/** The start of the reason of a run whose checks could not run (`wait_ci`'s blocked verdict). */
export const CI_BLOCKED_REASON = 'Checks that need a person, not a code change';

/** How a CI verdict's reason names the commit it checked. */
export const CI_COMMIT_CHECKED = 'Commit checked:';

/**
 * The commit a blocked CI verdict's reason says it checked, or null (not a
 * blocked verdict, or one from before the reason named it). A retry resumes
 * at CI only while the pull request's head is still that commit.
 */
export function ciBlockedCommitIn(reason: string): string | null {
  if (!reason.includes(CI_BLOCKED_REASON)) return null;
  const at = reason.lastIndexOf(CI_COMMIT_CHECKED);
  if (at < 0) return null;
  return /^\s*([0-9a-f]{7,40})\b/.exec(reason.slice(at + CI_COMMIT_CHECKED.length))?.[1] ?? null;
}

/**
 * Whether a run's reason is a blocked CI verdict, and the causes it names.
 * Null: not a blocked CI verdict. An empty list: blocked for another reason
 * (a commit status in `error`, a check waiting for approval).
 */
export function ciBlockedCausesIn(reason: string): CiBlockedCause[] | null {
  if (!reason.includes(CI_BLOCKED_REASON)) return null;
  return CI_BLOCKED_CAUSES.filter((cause) => reason.includes(CI_BLOCKED_CAUSE_TEXT[cause]));
}
