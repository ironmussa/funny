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

export type RoleName = 'triage' | 'review' | 'spec' | 'sentinel';

/** What a role runs on: an issue, a pull request's head commit, a red base commit. */
export type RoleSubject =
  | { role: 'triage'; issueNumber: number; issueTitle: string }
  | { role: 'review'; issueNumber: number; issueTitle: string; sha: string }
  | { role: 'spec'; issueNumber: number; issueTitle: string }
  | { role: 'sentinel'; baseBranch: string; redSha: string };

const MAX_TITLE = 200;

const ROLES: readonly RoleName[] = ['triage', 'review', 'spec', 'sentinel'];

const TAG: Record<RoleName, string> = {
  triage: '[Factory triage]',
  review: '[Factory review]',
  spec: '[Factory spec]',
  sentinel: '[Factory sentinel]',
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
  }
}

/** The subject's thread title: its prefix and the issue's title, cut to 200 characters. */
export function roleThreadTitle(subject: RoleSubject): string {
  const tail = subject.role === 'sentinel' ? '' : subject.issueTitle;
  return `${roleThreadPrefix(subject)}${tail}`.slice(0, MAX_TITLE);
}

/** The role a thread title belongs to, or null when it is no role's. */
export function roleOfThreadTitle(title: string): RoleName | null {
  return ROLES.find((role) => title.startsWith(`${TAG[role]} `)) ?? null;
}
