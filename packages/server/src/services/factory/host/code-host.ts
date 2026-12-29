/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: domain
 *
 * The system that holds the factory's code (openspec factory-host-ports): the
 * repository's contents and branches, its pull requests with their CI and
 * their merge, and what a lane does there. Every call names who asks (the
 * factory's enabler), whose access caps the credential the adapter uses.
 */

import type { ResultAsync } from 'neverthrow';

import type { HostCallError } from './errors.js';
import type { FactoryRepoReader } from './issue-tracker.js';
import type { FactoryLaneBranches, FactoryLaneReportReads } from './lanes.js';
import type { FactoryPullRequests } from './pull-requests.js';
import type { CiState, FailingCheck, HostRepoRef, RevertPullRequest } from './types.js';

/** Which pull requests a lookup by branch considers. */
export type PullRequestLookup = 'open' | 'all';

/** A pull request found by its head branch. */
export interface FactoryPullRequestFound {
  number: number;
  url: string;
  /** The branch it merges into, when the host said. */
  baseRef?: string;
}

/** A commit on a branch, with what a revert is recognized by. */
export interface BranchCommit {
  sha: string;
  /** The full commit message. */
  message: string;
  /** When it was committed (ISO time). */
  committedAt: string;
}

/** An entry of a folder of the repository, at one commit. */
export interface RepoEntry {
  name: string;
  type: 'file' | 'dir' | 'symlink' | 'other';
  /** Git's id of its content: a folder's changes when anything inside it does. */
  oid: string;
  /** Bytes, for a file. */
  size: number;
}

/** A new file, offered as a pull request into the DEFAULT branch. */
export interface ProposedFile {
  /** A branch that does not exist yet. */
  branch: string;
  path: string;
  content: string;
  title: string;
  body: string;
}

export interface CodeHost {
  /** The project's repository on the host, or null when it cannot be resolved now. */
  resolveRepo(userId: string, projectId: string): Promise<HostRepoRef | null>;
  /**
   * The names in a directory of the DEFAULT branch: its files, or its
   * subdirectories with `kind: 'dir'`; empty when it is absent.
   */
  listDefaultBranchDir(
    reader: FactoryRepoReader,
    path: string,
    kind?: 'file' | 'dir',
  ): ResultAsync<string[], HostCallError>;
  /**
   * A file on the repository's DEFAULT branch (never another branch, so a pull
   * request cannot change the flow that reviews it), or null when it is absent.
   */
  readDefaultBranchFile(
    reader: FactoryRepoReader,
    path: string,
  ): ResultAsync<string | null, HostCallError>;
  /** The default branch and the commit it is at now. */
  defaultBranchHead(
    reader: FactoryRepoReader,
  ): ResultAsync<{ branch: string; sha: string }, HostCallError>;
  /** A file as of `ref` (a commit of the default branch), or null when absent there. */
  readFileAt(
    reader: FactoryRepoReader,
    path: string,
    ref: string,
  ): ResultAsync<string | null, HostCallError>;
  /** The entries of a folder as of commit `sha`, or null when it is absent there. */
  listFolderAt(
    reader: FactoryRepoReader,
    path: string,
    sha: string,
  ): ResultAsync<RepoEntry[] | null, HostCallError>;
  /** Write a file that does not exist on a new branch, and open its pull request. */
  proposeFile(
    reader: FactoryRepoReader,
    file: ProposedFile,
  ): ResultAsync<{ number: number; url: string }, HostCallError>;
  /**
   * The pull request whose head is `branch` in the repository itself, or null:
   * the open one unless `state` is `'all'` (the newest, merged or closed too).
   */
  findPullRequest(
    reader: FactoryRepoReader,
    branch: string,
    state?: PullRequestLookup,
  ): ResultAsync<FactoryPullRequestFound | null, HostCallError>;
  /**
   * Whether `branch` has commits the DEFAULT branch does not (none when it is
   * absent); `against` names another branch to compare with (the one a run
   * started from, when not its base).
   */
  branchAhead(
    reader: FactoryRepoReader,
    branch: string,
    against?: string,
  ): ResultAsync<boolean, HostCallError>;
  /** The name of the repository's DEFAULT branch: what a run's worktree starts from. */
  defaultBranch(reader: FactoryRepoReader): ResultAsync<string, HostCallError>;
  /** Whether the reader may write to the repository, checked with their own access. */
  mayWrite(reader: FactoryRepoReader): ResultAsync<boolean, HostCallError>;
  /**
   * The commit `branch` is at and the verdict of its checks (the base branch
   * after merges). A commit's own SHA is answered the same way.
   */
  branchState(
    reader: FactoryRepoReader,
    branch: string,
  ): ResultAsync<{ sha: string; ci: CiState }, HostCallError>;
  /**
   * Which of `checks`, failed on commit `sha`, also passed on that commit in
   * another run of the same workflow (openspec factory-flaky-base-recheck, D3).
   * Absent: unknown, read as none.
   */
  passedElsewhere?(
    reader: FactoryRepoReader,
    sha: string,
    checks: readonly FailingCheck[],
  ): ResultAsync<FailingCheck[], HostCallError>;
  /**
   * Run again the failed jobs behind `checks`, with a credential that can do
   * nothing else. Refused, before anything is asked, when one of them is not a
   * job of the host's CI. Absent: nothing can be run again.
   */
  rerunFailedChecks?(
    reader: FactoryRepoReader,
    checks: readonly FailingCheck[],
  ): ResultAsync<void, HostCallError>;
  /**
   * The commit merged pull request `number` made on its base branch and the
   * verdict of that commit's checks, or null when it is not merged.
   */
  mergeCommitState(
    reader: FactoryRepoReader,
    number: number,
  ): ResultAsync<{ sha: string; ci: CiState } | null, HostCallError>;
  /**
   * The commits on `branch` made after `since` (ISO time), newest first. A
   * merge durability check reads their messages for a revert.
   */
  commitsSince(
    reader: FactoryRepoReader,
    branch: string,
    since: string,
  ): ResultAsync<BranchCommit[], HostCallError>;
  /** Open a pull request that reverts a merged one. Never merged by the factory. */
  revertPullRequest(
    reader: FactoryRepoReader,
    number: number,
    text: { title?: string; body?: string },
  ): ResultAsync<RevertPullRequest, HostCallError>;
  /**
   * Make `branch` from the head of the branch the factory merges into when it
   * does not exist (a lane's branch, change factory-lanes). Absent: the
   * factory cannot make branches, and a lane whose branch is missing is refused.
   */
  ensureBranch?(
    reader: FactoryRepoReader,
    branch: string,
  ): ResultAsync<'created' | 'exists', HostCallError>;
  /**
   * Whether `branch` exists on the host. Only reads. Absent: unknown, and
   * nothing is held or refused for it.
   */
  branchExists?(reader: FactoryRepoReader, branch: string): ResultAsync<boolean, HostCallError>;
  /** Whether `branch` contains commit `sha`. Absent: unknown, read as "not yet". */
  branchContains?(
    reader: FactoryRepoReader,
    branch: string,
    sha: string,
  ): ResultAsync<boolean, HostCallError>;
  /**
   * The branch operations of a lane sync, as the enabler (change factory-lanes,
   * D4). Absent: this factory syncs no lane.
   */
  laneBranches?(reader: FactoryRepoReader): FactoryLaneBranches;
  /**
   * What the description of a lane's finish pull request is built from, and
   * its one write (the finish body). Absent: the description names the issues only.
   */
  laneReports?(reader: FactoryRepoReader): FactoryLaneReportReads;
  /** The commit merged pull request `number` made, or null when it is not merged. */
  mergeCommit?(
    reader: FactoryRepoReader,
    number: number,
  ): ResultAsync<string | null, HostCallError>;
  /** CI state and merge of a run's pull request (`wait_ci` / `merge`). */
  pullRequests: FactoryPullRequests;
}
