// The check of `.funny/automations/security-review.yaml`: the commits of the last whole
// weeks that touch code where a mistake is a security problem, one line of JSON per
// week and area.
//
//   bun scripts/security-review.ts
//
// A week goes from Monday to Monday, UTC, and only a week that ended is a finding. The one
// before is listed too, so a run that did not happen loses nothing; the automation gives
// its agent each finding once.
//
// The automation opens no issue, on purpose: this repository is public.

import { dayOf } from './lib/abbacchio-query';
import { type Commit, commitsIn } from './lib/git-history';

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKS = 2;
/** The agent gets 3,500 characters of a finding. */
const MAX_COMMIT_CHARS = 3_000;
const MAX_SUBJECT_CHARS = 72;

const NOT_REVIEWED = /(?:^|\/)__tests__\/|\.(?:test|spec|stories)\.tsx?$|\.md$|^openspec\//;

/** What each area protects. A commit counts in the first one it touches, the most delicate first. */
const AREAS: readonly [string, RegExp][] = [
  [
    'accounts-and-access',
    /\/(?:lib|middleware)\/(?:auth|login|password|thread-access|project-access|proxy)|\/auth\/|account-(?:state|revocation)|personal-access-tokens|invite|work-access|sharing/,
  ],
  [
    'runner-isolation',
    /services\/(?:runner-access|grpc)\/|runner-(?:scope|resolver|manager)|data-(?:scope|ownership)|runner-data-operations|forwarded-identity|thread-lineage/,
  ],
  [
    'secrets-and-tokens',
    /secret|crypto|stored-token|github-app|github-auth|mcp-(?:connections|relay)|credential/,
  ],
  [
    'agent-limits',
    /tool-(?:policy|approval)|claude-tool-gate|read-only|bash-rule|thread-messages\/|agent-(?:issues|settings)|permission|sandbox/,
  ],
  [
    'public-doors',
    /public-api\/|routes\/public|artifacts\/|webhook|socketio\/|server\/src\/(?:app|routes\/)|chrome-extension\/|desktop\/src\//,
  ],
  [
    'commands-and-files',
    /git\/(?:process|checkout-path|worktree)|routes\/(?:files|browse|git)|workspace-cleanup|pty-|private-directory|commit-hooks/,
  ],
  [
    'build-and-dependencies',
    /^\.github\/|^bun\.lock$|^lefthook\.yml$|git-hooks\/|install-|railpack/,
  ],
];

export const areaOf = (files: readonly string[]): string | undefined => {
  const reviewed = files.filter((file) => !NOT_REVIEWED.test(file));
  return AREAS.find(([, code]) => reviewed.some((file) => code.test(file)))?.[0];
};

/** The start of the week of a moment: Monday at 00:00 UTC. 1970 began on a Thursday. */
export const weekOf = (at: number) => {
  const day = Math.floor(at / DAY_MS);
  return (day - ((day + 3) % 7)) * DAY_MS;
};

/** A short name for a set of commits. */
const setOf = (commits: readonly Commit[]) =>
  Bun.hash(
    commits
      .map(({ sha }) => sha)
      .sort()
      .join(),
  ).toString(36);

/** The findings for the commits of the last weeks that ended, the last week first. */
export function reviewFindings(commits: readonly Commit[], now: number): string[] {
  const thisWeek = weekOf(now);
  return Array.from({ length: WEEKS }, (_, back) => thisWeek - (back + 1) * 7 * DAY_MS).flatMap(
    (start) => {
      const week = commits.filter(({ at }) => weekOf(at) === start);
      const byArea = Map.groupBy(week, ({ files }) => areaOf(files));
      return AREAS.flatMap(([area]) => {
        const all = byArea.get(area) ?? [];
        if (all.length === 0) return [];
        let left = MAX_COMMIT_CHARS;
        const listed = all
          .map(({ sha, subject }) => `${sha} ${subject.slice(0, MAX_SUBJECT_CHARS)}`)
          .filter((line) => (left -= JSON.stringify(line).length + 1) >= 0);
        return JSON.stringify({
          // A commit can reach master after its week ended: then the week is another finding.
          id: `security-review:${dayOf(start)}:${area}:${setOf(all)}`,
          ...{ count: all.length, notListed: all.length - listed.length, commits: listed },
        });
      });
    },
  );
}

if (import.meta.main) {
  const commits = commitsIn('HEAD');
  if (commits.length === 0) throw new Error('this checkout has no commit');
  for (const finding of reviewFindings(commits, Date.now())) console.log(finding);
}
