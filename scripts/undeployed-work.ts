// The check of `.funny/automations/undeployed-work.yaml`: one line of JSON when work
// has waited on this branch for days without being deployed to production.
//
//   bun scripts/undeployed-work.ts
//
// The deployed commit is read from the client production serves to anybody: its build
// writes its version there. No token is used and nothing is deployed. The runner
// answers nobody, so its commit is not known; the finding says so.
//
// The id is the deployed commit: more commits on the branch do not make it a new
// finding, a deploy does. Fails when production does not answer, says no commit, or
// says one this checkout does not have.

import { dayOf, daysAgo } from './lib/abbacchio-query';
import { commitsIn, git, type Commit } from './lib/git-history';

/** Public: docs/guides/railway-deploy.md names it. */
const PRODUCTION = 'https://funny-server-production.up.railway.app';
const TIMEOUT_MS = 20_000;
/** How far from the page the files it loads are followed. */
const MAX_DEPTH = 4;

const MIN_DAYS = 2;
/** The agent gets 3,500 characters of a finding. */
const MAX_SUBJECT_CHARS = 2_200;
const MAX_MIGRATIONS = 12;

const RUNNER_CODE = /^(?:packages\/(?:runtime|core|native-git)\/|railpack\.json|bun\.lock)/;
const SERVER_CODE = /^(?:packages\/(?:server|client|client-core|api|sandbox)\/|bun\.lock)/;
const SHARED_CODE = /^packages\/shared\//;
const NOT_DEPLOYED = /(?:\/__tests__\/|\.(?:test|stories)\.tsx?$|\.md$)/;

/** The commit a file of the built client says it was built from. */
export const deployedCommitIn = (script: string): string | undefined =>
  /version:[`"'][^`"']*[`"'],commit:[`"']([a-f\d]{7,40})[`"']/.exec(script)?.[1];

/** The scripts a page or a script of the built client loads, by their path. */
export const scriptsIn = (text: string): string[] => [
  ...new Set(
    [...text.matchAll(/(?:\/?assets\/|\.\/)([\w.-]+\.js)\b/g)].map(([, name]) => `/assets/${name}`),
  ),
];

async function read(path: string): Promise<string> {
  const answer = await fetch(PRODUCTION + path, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!answer.ok) throw new Error(`production answered ${answer.status} to ${path}`);
  return answer.text();
}

async function deployedCommit(): Promise<string> {
  const seen = new Set<string>();
  let texts = [await read('/')];
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const next = texts.flatMap(scriptsIn).filter((path) => !seen.has(path));
    for (const path of next) seen.add(path);
    texts = await Promise.all([...new Set(next)].map(read));
    const found = texts.map(deployedCommitIn).find(Boolean);
    if (found) return found;
  }
  throw new Error(`no commit in the ${seen.size} scripts production serves`);
}

/** What a delay hurts most first: security, fixes, what users get, the rest. */
function rank({ subject }: Commit): number {
  if (/security/i.test(subject)) return 0;
  if (/^fix/.test(subject)) return /^fix\(client\)/.test(subject) ? 2 : 1;
  return /^(?:feat|perf|revert)/.test(subject) ? 3 : 4;
}

/** As many subjects as fit, the most important first and then the oldest. */
function subjectsOf(commits: readonly Commit[]): string[] {
  let left = MAX_SUBJECT_CHARS;
  return commits
    .toSorted((a, b) => rank(a) - rank(b) || a.at - b.at)
    .flatMap(({ sha, subject }) => {
      const line = `${sha} ${subject.slice(0, 120)}`;
      left -= line.length + 3;
      return left >= 0 ? line : [];
    });
}

/** The finding for the commits after the deployed one, or none while they are recent. */
export function undeployedFinding(
  deployed: string,
  commits: readonly Commit[],
  migrations: readonly string[],
  now: number,
): string | undefined {
  const changes = commits.flatMap((commit) => {
    const files = commit.files.filter((file) => !NOT_DEPLOYED.test(file));
    const isDeployed = [RUNNER_CODE, SERVER_CODE, SHARED_CODE].some((code) =>
      files.some((file) => code.test(file)),
    );
    return isDeployed ? { ...commit, files } : [];
  });
  const oldest = Math.min(...changes.map(({ at }) => at));
  if (now - oldest < MIN_DAYS * 24 * 60 * 60 * 1000 || changes.length === 0) return undefined;
  const touching = (code: RegExp) =>
    changes.filter(({ files }) => files.some((f) => code.test(f) || SHARED_CODE.test(f))).length;
  return JSON.stringify({
    id: `undeployed:${deployed.slice(0, 8)}`,
    waitingSince: dayOf(oldest),
    commits: changes.length,
    fixes: changes.filter(({ subject }) => /^fix/.test(subject)).length,
    commitsForTheServer: touching(SERVER_CODE),
    commitsForTheRunner: touching(RUNNER_CODE),
    runnerCommit: 'not known: assumed to be the same as the deployed one',
    migrations: migrations.slice(0, MAX_MIGRATIONS),
    subjects: subjectsOf(changes),
  });
}

const MIGRATIONS = 'packages/server/src/db/migrate.ts';
const migrationsAt = (commit: string) =>
  [...git('show', `${commit}:${MIGRATIONS}`).matchAll(/^\s+name: '(\w+)'/gm)].map(
    ([, name = '']) => name,
  );

if (import.meta.main) {
  const deployed = await deployedCommit();
  if (!Bun.spawnSync(['git', 'merge-base', '--is-ancestor', deployed, 'HEAD']).success) {
    throw new Error(`production runs ${deployed}, which is not in the history of this checkout`);
  }
  const commits = commitsIn(`${deployed}..HEAD`);
  const before = new Set(migrationsAt(deployed));
  const migrations = migrationsAt('HEAD').filter((name) => !before.has(name));
  const finding = undeployedFinding(deployed, commits, migrations, daysAgo(0));
  if (finding) console.log(finding);
}
