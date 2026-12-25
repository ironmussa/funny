/**
 * What each branch changes against the default branch, like a pull request
 * does (`git diff --shortstat <base>...<branch>`), for the commit graph's
 * branch chips. Read from commits, never from a checkout, so a branch that is
 * only on the remote has them too.
 */

import { createConcurrencyLimiter } from '@funny/shared/async';
import { internal, type DomainError } from '@funny/shared/errors';
import { okAsync, ResultAsync } from 'neverthrow';

import { getDefaultBranch } from './branch.js';
import { gitRead } from './process.js';
import { isSafeGitRefArg } from './ref-guard.js';

export interface BranchDiffStats {
  /** The branch's commit, as the caller named it. */
  tip: string;
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
}

type DiffTotals = Omit<BranchDiffStats, 'tip'>;

/** Diffs computed at once, whoever asks. */
const limit = createConcurrencyLimiter(4);

/** A repository with gigabytes of changed assets must not hold a place for longer. */
const DIFF_TIMEOUT_MS = 30_000;

/**
 * Totals by (fork commit, tip): the diff of two commits never changes, so an
 * entry is never stale. A diff that failed is kept as null, since asking again
 * would take as long and fail the same way.
 */
const totalsByCommits = new Map<string, DiffTotals | null>();
const TOTALS_CAPACITY = 2_000;

function rememberTotals(key: string, totals: DiffTotals | null): void {
  const oldest = totalsByCommits.keys().next();
  if (totalsByCommits.size >= TOTALS_CAPACITY && !oldest.done) totalsByCommits.delete(oldest.value);
  totalsByCommits.set(key, totals);
}

/** The totals of a `git diff --shortstat` line; an empty one is no change. */
export function parseShortstat(output: string): DiffTotals {
  const count = (unit: RegExp) => Number(unit.exec(output)?.[1] ?? 0);
  return {
    filesChanged: count(/(\d+) files? changed/),
    linesAdded: count(/(\d+) insertions?\(\+\)/),
    linesDeleted: count(/(\d+) deletions?\(-\)/),
  };
}

/**
 * For each of these commits (branch tips), what it changes since it left the
 * default branch. The default branch is both the local one and origin's: the
 * fork is from whichever is closer, so commits not pushed yet to origin's do
 * not count as the branch's. A tip with no changes, or that cannot be compared
 * (an unknown commit, no common history), is left out.
 */
export function getBranchDiffStats(
  cwd: string,
  tips: readonly string[],
): ResultAsync<BranchDiffStats[], DomainError> {
  const wanted = [...new Set(tips)].filter(isSafeGitRefArg);
  if (wanted.length === 0) return okAsync([]);
  return getDefaultBranch(cwd)
    .andThen((branch) => defaultBranchCommits(cwd, branch))
    .andThen((bases) =>
      ResultAsync.fromPromise(
        Promise.all(wanted.map((tip) => limit(() => statsOfTip(cwd, bases, tip)))),
        (error) => internal(String(error)),
      ),
    )
    .map((all) => all.filter((stats): stats is BranchDiffStats => stats !== null));
}

/** Where the default branch is, here and on origin. */
function defaultBranchCommits(
  cwd: string,
  branch: string | null,
): ResultAsync<string[], DomainError> {
  if (!branch) return okAsync([]);
  const refs = [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`];
  return ResultAsync.fromPromise(
    gitRead(['for-each-ref', '--format=%(objectname)', ...refs], { cwd, reject: false }),
    (error) => internal(String(error)),
  ).map(({ exitCode, stdout }) => (exitCode === 0 ? stdout.split('\n').filter(Boolean) : []));
}

async function statsOfTip(
  cwd: string,
  bases: readonly string[],
  tip: string,
): Promise<BranchDiffStats | null> {
  if (bases.length === 0) return null;
  // With several bases, git answers the best common ancestor with any of them.
  const forked = await gitRead(['merge-base', tip, ...bases], { cwd, reject: false });
  const fork = forked.stdout.trim();
  if (forked.exitCode !== 0 || !fork || fork === tip) return null;

  const key = `${fork} ${tip}`;
  let totals = totalsByCommits.get(key);
  if (totals === undefined) {
    totals = await diffTotals(cwd, fork, tip);
    rememberTotals(key, totals);
  }
  return totals && totals.filesChanged > 0 ? { tip, ...totals } : null;
}

async function diffTotals(cwd: string, from: string, to: string): Promise<DiffTotals | null> {
  // Files over 8 MB count as changed without reading their lines, like the
  // native branch summary: large assets made it inflate gigabytes of pack data.
  const args = ['-c', 'core.bigFileThreshold=8m', 'diff', '--shortstat', '--no-ext-diff', from, to];
  const result = await gitRead([...args, '--'], {
    cwd,
    reject: false,
    timeout: DIFF_TIMEOUT_MS,
  }).catch(() => null);
  return result?.exitCode === 0 ? parseShortstat(result.stdout) : null;
}
