/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * Whether a merge commit holds exactly what a clean merge of its two parents
 * gives. Two parents prove nothing of the content: whoever pushes the run's
 * branch can commit any tree with them, and what was judged of the first
 * parent (its review, its proof, a member's approval) would hold for it. The
 * merge is made again on the code host, on a temporary branch, where neither
 * the implementing agent nor its checkout can change the answer.
 */

import { err, ok, type Result } from 'neverthrow';

import { log } from '../../../lib/logger.js';
import type { FactoryLandingHost, HostCallError } from '../host/index.js';

type CleanMergeHost = Pick<
  FactoryLandingHost,
  'sameTreeCommit' | 'setBranch' | 'mergeRefInto' | 'treeOf' | 'deleteBranch'
>;

/** What the temporary branches of this check start with. */
const CHECK_BRANCH_PREFIX = 'factory/merge-check/';

export interface MergeToCheck {
  repo: string;
  /** The commit before the merge. */
  from: string;
  /** The base branch's commit it was merged with. */
  base: string;
  /** The merge commit. */
  merged: string;
}

/** Make the merge again on `branch` and compare the trees; an error the host gave. */
async function sameAsRemade(
  host: CleanMergeHost,
  { repo, from, base, merged }: MergeToCheck,
  branch: string,
): Promise<Result<boolean, HostCallError>> {
  // From a commit with the same files and `[skip ci]`: pushing `from` itself
  // to a new branch would run the repository's workflows on it.
  const start = await host.sameTreeCommit(repo, from, 'Check a base merge [skip ci]');
  if (start.isErr()) return err(start.error);
  const placed = await host.setBranch(repo, branch, start.value);
  if (placed.isErr()) return err(placed.error);
  const remade = await host.mergeRefInto(repo, branch, base, 'Check a base merge [skip ci]');
  if (remade.isErr()) return err(remade.error);
  if (remade.value.kind !== 'merged') return ok(false);
  const expected = await host.treeOf(repo, remade.value.sha);
  if (expected.isErr()) return err(expected.error);
  const actual = await host.treeOf(repo, merged);
  return actual.map((tree) => tree === expected.value);
}

/** Whether `merged` has the files of a clean merge of `from` and `base`, or why the host could not say. */
async function isCleanMerge(
  host: CleanMergeHost,
  merge: MergeToCheck,
): Promise<Result<boolean, HostCallError>> {
  const branch = `${CHECK_BRANCH_PREFIX}${merge.merged}-${crypto.randomUUID().slice(0, 8)}`;
  const same = await sameAsRemade(host, merge, branch);
  const deleted = await host.deleteBranch(merge.repo, branch);
  const failed = same.isErr() ? same : deleted;
  if (failed.isErr()) {
    log.warn('Issue factory could not check a base merge on the host, or clean up after it', {
      namespace: 'factory',
      repo: merge.repo,
      merged: merge.merged,
      error: failed.error.message,
    });
  }
  return same;
}

/**
 * `isCleanMerge`, remembering the merges found clean (a commit never changes)
 * and why the last one could not be checked. Any answer but a clean merge is
 * asked again, since the host may not have been able to say.
 */
export function cleanMergeCheck(
  hostFor: ((owner: { userId: string; projectId: string }) => FactoryLandingHost) | undefined,
) {
  const clean = new Set<string>();
  let unchecked: string | null = null;
  return {
    async isClean(
      owner: { userId: string; projectId: string },
      merge: MergeToCheck,
    ): Promise<boolean> {
      unchecked = null;
      const key = `${merge.from}..${merge.merged}`;
      if (clean.has(key)) return true;
      // Without a host to make the merge on, nothing says what the commit holds.
      if (!hostFor) return false;
      const answer = await isCleanMerge(hostFor(owner), merge);
      if (answer.isErr()) unchecked = answer.error.message;
      if (!answer.unwrapOr(false)) return false;
      clean.add(key);
      return true;
    },
    /** Why the last merge asked about could not be checked on the host; null when it was. */
    unchecked: (): string | null => unchecked,
  };
}
