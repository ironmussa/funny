// The check of `.funny/automations/leaked-secrets.yaml`: the secrets in the commits of
// the branches pushed to GitHub, one line of JSON each. Never the secret itself.
//
//   bun scripts/leaked-secrets.ts
//
// CI reads the default branch and the pull requests. A branch with no pull request is as
// public, and nothing read it. The commits are downloaded without creating a ref here.
// Fails when GitHub or the scanner gives no answer.
//
// The automation opens no issue, on purpose: this repository is public, and a finding
// says where the secret is.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { git } from './lib/git-history';

/** The part of a betterleaks finding this script reads: not `Match` nor `Secret`. */
export interface Leak {
  RuleID: string;
  File: string;
  StartLine: number;
  Commit: string;
  Date: string;
}

/** The commits at the end of the branches in the output of `git ls-remote --heads`. */
export const headsIn = (listing: string): Map<string, string> =>
  new Map(
    listing
      .split('\n')
      .filter(Boolean)
      .map((row) => {
        const [sha = '', ref = ''] = row.split('\t');
        return [ref.replace('refs/heads/', ''), sha];
      }),
  );

/** One finding per secret, whatever else the report says of it. */
export const leakFindings = (
  leaks: readonly Leak[],
  branchesWith: (commit: string) => string[],
): string[] => [
  ...new Set(
    leaks.map(({ RuleID, File, StartLine, Commit, Date: date }) =>
      JSON.stringify({
        id: `leaked-secret:${RuleID}:${File}:${Commit.slice(0, 12)}`,
        line: StartLine,
        date: date.slice(0, 10),
        branches: branchesWith(Commit).slice(0, 5),
      }),
    ),
  ),
];

if (import.meta.main) {
  const heads = headsIn(git('ls-remote', '--heads', 'origin'));
  if (!heads.has('master')) throw new Error('GitHub listed no master branch');
  const commits = [...new Set(heads.values())];
  git('fetch', '--quiet', '--no-write-fetch-head', '--no-tags', 'origin', ...commits);
  const folder = mkdtempSync(join(tmpdir(), 'funny-leaks-'));
  try {
    const report = join(folder, 'report.json');
    const others = commits.filter((sha) => sha !== heads.get('master'));
    const range = `${others.join(' ')} --not ${heads.get('master')}`;
    if (others.length > 0) {
      const run = Bun.spawnSync(
        [
          ...[process.execPath, 'scripts/betterleaks.ts', 'git', `--log-opts=${range}`],
          // Its own code for "found some", so that no other failure looks like it.
          ...['--exit-code=9', '--report-format=json', `--report-path=${report}`, '.'],
        ],
        { stdout: 'ignore', stderr: 'ignore' },
      );
      // Its output is left out of the error: it can quote the line it found.
      if (run.exitCode !== 0 && run.exitCode !== 9) {
        throw new Error(`betterleaks exited ${run.exitCode}`);
      }
      const leaks: Leak[] = JSON.parse(readFileSync(report, 'utf8'));
      const isIn = (commit: string, head: string) =>
        Bun.spawnSync(['git', 'merge-base', '--is-ancestor', commit, head]).success;
      const branchesWith = (commit: string) =>
        [...heads].flatMap(([name, head]) => (isIn(commit, head) ? [name] : []));
      for (const finding of leakFindings(leaks, branchesWith)) console.log(finding);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
