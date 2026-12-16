/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: domain
 *
 * What the factory's own merge queue does on the code host for one enabler
 * (openspec factory-integration D4, factory-host-ports): read a branch's
 * rules, build and move the queue's branch, read its checks, and merge. Every
 * call is made with a credential capped by that enabler's access.
 */

import type { ResultAsync } from 'neverthrow';

import type { HostCallError } from './errors.js';
import type {
  BranchRules,
  CiState,
  HostQueueResult,
  HostRepoRef,
  MergeMethod,
  MergePullRequestResult,
  MergeRefResult,
  PullRequestMergeability,
} from './types.js';

export interface FactoryLandingHost {
  branchRules(repo: HostRepoRef, branch: string): ResultAsync<BranchRules, HostCallError>;
  /** The commit a branch points at. */
  branchHead(repo: HostRepoRef, branch: string): ResultAsync<string, HostCallError>;
  /** Point branch `name` at `sha`, creating it or moving it (a queue's own branch only). */
  setBranch(repo: HostRepoRef, name: string, sha: string): ResultAsync<void, HostCallError>;
  /** Merge `ref` into `branch` on the host, with `message`. */
  mergeRefInto(
    repo: HostRepoRef,
    branch: string,
    ref: string,
    message: string,
  ): ResultAsync<MergeRefResult, HostCallError>;
  /**
   * A new commit with `sha`'s tree and `sha` as its parent: the same files,
   * a new commit for CI to test (a message without `[skip ci]`, or a re-test).
   */
  sameTreeCommit(
    repo: HostRepoRef,
    sha: string,
    message: string,
  ): ResultAsync<string, HostCallError>;
  /** The tree of commit `sha` (two commits with the same tree hold the same files). */
  treeOf(repo: HostRepoRef, sha: string): ResultAsync<string, HostCallError>;
  /** The CI verdict of commit `sha`, counting only `required` when given. */
  checks(
    repo: HostRepoRef,
    sha: string,
    required?: readonly string[],
  ): ResultAsync<CiState, HostCallError>;
  /** The names of the checks that reported on commit `sha`. */
  checkNames(repo: HostRepoRef, sha: string): ResultAsync<string[], HostCallError>;
  /** Merge pull request `number`, only while its head is `sha`. */
  mergePullRequest(
    repo: HostRepoRef,
    number: number,
    input: { sha: string; method: MergeMethod },
  ): ResultAsync<MergePullRequestResult, HostCallError>;
  pullRequestMergeability(
    repo: HostRepoRef,
    number: number,
  ): ResultAsync<PullRequestMergeability, HostCallError>;
  /** Add the pull request to the host's merge queue, only while its head is `sha`. */
  enqueueInHostQueue(
    repo: HostRepoRef,
    number: number,
    sha: string,
  ): ResultAsync<HostQueueResult, HostCallError>;
  /**
   * Delete a branch; one already gone is fine. With `retargetTo`, the open
   * pull requests based on it move there first (the branch stays when they
   * cannot), since a host may close them otherwise.
   */
  deleteBranch(
    repo: HostRepoRef,
    branch: string,
    retargetTo?: string,
  ): ResultAsync<void, HostCallError>;
  /** The paths changed between commits `from` and `to` (a host may cut a long list). */
  changedPaths(repo: HostRepoRef, from: string, to: string): ResultAsync<string[], HostCallError>;
}
