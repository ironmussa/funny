/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: value-object
 * @domain layer: domain
 *
 * A read-only role thread's identity (openspec factory-role-runner, D6): its
 * title. A run adopts the thread it already started by the title's prefix,
 * so these strings must not change: a server upgraded mid-run adopts the
 * threads the previous one started. Built and parsed only here.
 */

export type RoleName = 'triage' | 'review' | 'spec' | 'sentinel' | 'comments' | 'scorer';

/** What a role runs on: an issue, a pull request's head commit, a red base commit. */
export type RoleSubject =
  | { role: 'triage'; issueNumber: number; issueTitle: string }
  | { role: 'review'; issueNumber: number; issueTitle: string; sha: string }
  | { role: 'spec'; issueNumber: number; issueTitle: string }
  | { role: 'sentinel'; baseBranch: string; redSha: string }
  /** The comments on a run's pull request, in one triage round (openspec factory-pr-comments). */
  | { role: 'comments'; issueNumber: number; issueTitle: string; prNumber: number; round: number }
  /** The comments on a lane's finish pull request, in one triage round (openspec factory-delivery). */
  | { role: 'comments'; lane: string; prNumber: number; round: number }
  /** Post-merge rubric scorer (openspec factory-definition-and-measurement, D5). */
  | { role: 'scorer'; scorerName: string; runId: string; issueNumber: number | null };

const MAX_TITLE = 200;

const ROLES: readonly RoleName[] = ['triage', 'review', 'spec', 'sentinel', 'comments', 'scorer'];

const TAG: Record<RoleName, string> = {
  triage: '[Factory triage]',
  review: '[Factory review]',
  spec: '[Factory spec]',
  sentinel: '[Factory sentinel]',
  comments: '[Factory comments]',
  scorer: '[Factory scorer]',
};

/** The stable start of the subject's thread title, by which it is adopted. */
export function roleThreadPrefix(subject: RoleSubject): string {
  switch (subject.role) {
    case 'triage':
    case 'spec':
      return `${TAG[subject.role]} #${subject.issueNumber} `;
    case 'review':
      return `${TAG.review} #${subject.issueNumber} ${subject.sha.slice(0, 8)} `;
    case 'sentinel':
      return `${TAG.sentinel} ${subject.baseBranch} ${subject.redSha.slice(0, 8)}`;
    case 'comments':
      return 'lane' in subject
        ? `${TAG.comments} lane:${subject.lane} PR#${subject.prNumber} r${subject.round} `
        : `${TAG.comments} #${subject.issueNumber} PR#${subject.prNumber} r${subject.round} `;
    case 'scorer':
      return `${TAG.scorer} ${subject.scorerName} ${subject.issueNumber !== null ? `#${subject.issueNumber}` : `run-${subject.runId}`}`;
  }
}

/** The subject's thread title: its prefix and the issue's title, cut to 200 characters. */
export function roleThreadTitle(subject: RoleSubject): string {
  const tail =
    subject.role === 'sentinel' || subject.role === 'scorer' || 'lane' in subject
      ? ''
      : subject.issueTitle;
  return `${roleThreadPrefix(subject)}${tail}`.slice(0, MAX_TITLE);
}

/** The role a thread title belongs to, or null when it is no role's. */
export function roleOfThreadTitle(title: string): RoleName | null {
  return ROLES.find((role) => title.startsWith(`${TAG[role]} `)) ?? null;
}
