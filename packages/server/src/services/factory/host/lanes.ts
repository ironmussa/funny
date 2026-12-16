/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: domain
 *
 * What a lane does on the code host (openspec factory-lanes,
 * factory-host-ports): the branch operations of a lane sync and of "Finish
 * lane", and what the description of a finish pull request is built from.
 * Both are bound to one repository and one enabler when the code host hands
 * them out (`CodeHost.laneBranches`, `CodeHost.laneReports`).
 */

import type { ResultAsync } from 'neverthrow';

import type { HostCallError } from './errors.js';

/** One commit of a lane that is not a merge: what the lane itself changed. */
export interface LaneOwnCommit {
  sha: string;
  /** The first line of its message. */
  title: string;
}

/** A file a finish pull request changes. */
export interface LaneChangedFile {
  path: string;
  additions: number;
  deletions: number;
}

/** A commit of the finish branch that carries a lane commit. */
export interface LanePickPair {
  /** The commit on the finish branch. */
  sha: string;
  /** The lane commit it carries. */
  carries: string;
  title: string;
}

/** One check of a commit, as the host reports it. */
export interface LaneCheckRun {
  name: string;
  /** `queued`, `in_progress` or `completed`. */
  status: string;
  /** Set once completed: `success`, `failure`, `skipped`, `neutral`, `cancelled`, `timed_out`… */
  conclusion: string | null;
}

/** What a lane sync and "Finish lane" do to branches and pull requests. */
export interface FactoryLaneBranches {
  /** The commit `branch` is at, or null when the host has no such branch. */
  branchHead(branch: string): ResultAsync<string | null, HostCallError>;
  /**
   * Put `branch` at `sha`, making it when it does not exist. Forced: the
   * branch is the factory's own scratch branch of a lane sync.
   */
  resetBranch(branch: string, sha: string): ResultAsync<void, HostCallError>;
  /**
   * Merge commit `sha` into `branch` on the host: `merged`, `nothing` when the
   * branch already has it, or `conflict` (nothing is written then).
   */
  mergeInto(
    branch: string,
    sha: string,
    message: string,
  ): ResultAsync<'merged' | 'nothing' | 'conflict', HostCallError>;
  /** Open a pull request from `head` into `base`, or answer the open one there is. */
  openPullRequest(input: {
    head: string;
    base: string;
    title: string;
    body: string;
  }): ResultAsync<number, HostCallError>;
  /** Delete `branch`; one that is gone already is fine. */
  deleteBranch(branch: string): ResultAsync<void, HostCallError>;
  /** Whether `branch` contains commit `sha`. */
  branchContains(branch: string, sha: string): ResultAsync<boolean, HostCallError>;
  /** The commits of `head` over `base` that are the lane's own (no merges), oldest first. */
  ownCommits(base: string, head: string): ResultAsync<LaneOwnCommit[], HostCallError>;
  /** The lane commits that `head` already carries over `base`. */
  pickedCommits(base: string, head: string): ResultAsync<Set<string>, HostCallError>;
  /** Put commit `sha`'s change on `branch` as one commit. */
  cherryPick(
    branch: string,
    sha: string,
  ): ResultAsync<'picked' | 'empty' | 'conflict', HostCallError>;
}

/** What the description of a lane's finish pull request is built from, and its one write. */
export interface FactoryLaneReportReads {
  /** Pull request `number`'s body and head commit. */
  pullRequest(number: number): ResultAsync<{ body: string; headSha: string }, HostCallError>;
  /** Replace pull request `number`'s body. */
  setPullRequestBody(number: number, body: string): ResultAsync<void, HostCallError>;
  /** The files `head` changes over `base` (a host may cut a long list). */
  changedFiles(base: string, head: string): ResultAsync<LaneChangedFile[], HostCallError>;
  /** The commits of `head` over `base` that carry a lane commit, oldest first. */
  pickPairs(base: string, head: string): ResultAsync<LanePickPair[], HostCallError>;
  /** Commit `sha`'s change, comparable across branches. */
  commitPatch(sha: string): ResultAsync<string, HostCallError>;
  /** The checks of commit `sha` (the first hundred). */
  checkRuns(sha: string): ResultAsync<LaneCheckRun[], HostCallError>;
}
