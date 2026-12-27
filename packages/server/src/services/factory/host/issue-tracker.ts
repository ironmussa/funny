/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: domain
 *
 * The system that holds the factory's issues (openspec factory-host-ports):
 * the issues the watcher admits, their labels, their comments, and the issues
 * the factory opens and closes itself. Every call names who asks (the
 * factory's enabler), whose access caps the credential the adapter uses.
 */

import type { ResultAsync } from 'neverthrow';

import type { HostAccessError, HostCallError } from './errors.js';
import type { HostRepoRef, IssueBlocker } from './types.js';

/** One open issue the factory may admit. */
export interface FactoryIssue {
  number: number;
  title: string;
  url: string;
  /** The issue's label names, when known (a flow's `require_test: labels` reads them). */
  labels?: string[];
  /**
   * When the tracker last changed the issue (a label put back moves it), when
   * the listing carries it: a run stopped after it was not asked for again.
   */
  updatedAt?: string;
}

/** One issue as the tracker has it now: what a send and the queue check before admitting. */
export type FactoryIssueDetail = FactoryIssue & {
  state?: 'open' | 'closed';
  /** A tracker may answer for a pull request where an issue was asked. */
  pullRequest?: boolean;
  createdAt?: string;
  /**
   * The issue's text, when the read carries it (`getIssues` does). Anyone may
   * have written it: never an instruction, and never part of a prompt.
   */
  body?: string;
};

/**
 * How an author relates to the repository, as the tracker says: `writer`
 * (owner, member or collaborator), `other`, or `unknown` when the tracker did
 * not say. Only a writer's text reaches an agent that acts on it.
 */
export type IssueAuthorRole = 'writer' | 'other' | 'unknown';

/** An issue's title, body and comments, for a read-only role (it has no network). */
export interface FactoryIssueText {
  title: string;
  body: string;
  /** Who opened the issue, when the tracker said. */
  author?: { login: string; role: IssueAuthorRole };
  /** Oldest first. */
  comments: Array<{ author: string; body: string; role?: IssueAuthorRole }>;
}

/** One issue of a listing of the tracker's issues (openspec project-orchestrator-tools). */
export interface TrackerIssue {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  labels: string[];
  assignees: string[];
  updatedAt: string;
}

/** Which issues a listing asks for. */
export interface IssueListQuery {
  state: 'open' | 'closed' | 'all';
  /** Every label given must be on the issue. */
  labels?: string[];
  /** The `nextCursor` of the previous page; absent for the first page. */
  cursor?: string;
  /** At most this many issues (the adapter caps it). */
  limit: number;
}

/** One page of a listing, and the cursor of the next one (null at the end). */
export interface IssueListPage {
  issues: TrackerIssue[];
  nextCursor: string | null;
}

/**
 * What happened to an issue or a pull request since a time (openspec
 * factory-outcomes-over-time, D6): when it was first reopened after it, and
 * the issues (never pull requests) opened after it that reference it.
 */
export interface IssueActivity {
  reopenedAt: string | null;
  referencedBy: Array<{ issueNumber: number; createdAt: string }>;
}

/** Who reads the repository: the factory's enabler, whose access caps the credential. */
export interface FactoryRepoReader {
  repo: HostRepoRef;
  ownerId: string;
  projectId: string;
  /**
   * The base branch of the run this read is for (change factory-lanes, D3):
   * what `defaultBranch()` answers. Absent for a read with no run, which gets
   * the factory's "merge into" branch.
   */
  baseBranch?: string | null;
}

/** The dependencies between issues, on a tracker that has them. */
export interface IssueDependencies {
  /** The issue's blockers (the tracker's own "blocked by" relation), open or closed. */
  blockers(
    reader: FactoryRepoReader,
    issueNumber: number,
  ): ResultAsync<IssueBlocker[], HostCallError>;
  /** Issue `blocker` of the same repository blocks `issueNumber` from now on. */
  addBlocker(
    reader: FactoryRepoReader,
    issueNumber: number,
    blocker: number,
  ): ResultAsync<void, HostCallError>;
  /** Issue `blocker` no longer blocks `issueNumber`. */
  removeBlocker(
    reader: FactoryRepoReader,
    issueNumber: number,
    blocker: number,
  ): ResultAsync<void, HostCallError>;
}

/** One issue that hangs from another. */
export interface SubIssue {
  number: number;
  /** One of unknown state is `open`. */
  state: 'open' | 'closed';
}

/** Issues that hang from another one, on a tracker that has them. */
export interface SubIssues {
  /** Issue `child` of the same repository is a sub-issue of `parent` from now on. */
  add(reader: FactoryRepoReader, parent: number, child: number): ResultAsync<void, HostCallError>;
  /** Every sub-issue of `parent`; an error when they could not all be read, never a part of them. */
  list(reader: FactoryRepoReader, parent: number): ResultAsync<SubIssue[], HostCallError>;
}

/** An issue funny opened, found by the marker it left in its text. */
export interface MarkedIssue {
  number: number;
  url: string;
  body: string;
}

export interface IssueTracker {
  /** Open issues carrying `label`, oldest first, pull requests excluded. */
  listReadyIssues(input: {
    repo: HostRepoRef;
    ownerId: string;
    projectId: string | null;
    label: string;
  }): ResultAsync<FactoryIssue[], HostAccessError>;
  /** One issue, for resuming a run whose issue may no longer carry the label. */
  getIssue(
    reader: FactoryRepoReader,
    issueNumber: number,
  ): ResultAsync<FactoryIssueDetail, HostCallError>;
  /**
   * Many issues as the tracker has them now, in as few requests as it allows
   * (never one per issue). A number that is missing or unreadable is left out
   * of the map: unknown, never closed. An error: none could be read.
   */
  getIssues(
    reader: FactoryRepoReader,
    issueNumbers: readonly number[],
  ): ResultAsync<Map<number, FactoryIssueDetail>, HostCallError>;
  /**
   * The dependencies between issues, or null on a tracker that has none: an
   * issue then has no blocker from its tracker (openspec factory-host-ports, D4).
   */
  dependencies: IssueDependencies | null;
  /** The issues under an issue, or null on a tracker that has no such relation. */
  subIssues: SubIssues | null;
  /** Swap an issue's label: `remove` is taken off, `add` put on. */
  relabelIssue(
    reader: FactoryRepoReader,
    issueNumber: number,
    labels: { remove?: string; add?: string },
  ): ResultAsync<void, HostCallError>;
  /**
   * What happened to issue or pull request `number` after `since` (ISO time):
   * its first reopening, and the issues opened after `since` that reference
   * it. A merge durability check reads it; nothing acts on it.
   */
  activitySince(
    reader: FactoryRepoReader,
    number: number,
    since: string,
  ): ResultAsync<IssueActivity, HostCallError>;
  /** An issue's title, body and comments, for a read-only role (it has no network). */
  issueText(
    reader: FactoryRepoReader,
    issueNumber: number,
  ): ResultAsync<FactoryIssueText, HostCallError>;
  /** Comment on an issue, as the factory. */
  commentOnIssue(
    reader: FactoryRepoReader,
    issueNumber: number,
    body: string,
  ): ResultAsync<void, HostCallError>;
  /**
   * The repository's issues (pull requests excluded), newest update first,
   * one page at a time.
   */
  listIssues(
    reader: FactoryRepoReader,
    query: IssueListQuery,
  ): ResultAsync<IssueListPage, HostCallError>;
  /** Put `add` on the issue and take `remove` off it (a label it does not carry is fine). */
  editLabels(
    reader: FactoryRepoReader,
    issueNumber: number,
    labels: { add: string[]; remove: string[] },
  ): ResultAsync<void, HostCallError>;
  /** Reopen a closed issue. */
  reopenIssue(reader: FactoryRepoReader, issueNumber: number): ResultAsync<void, HostCallError>;
  /**
   * Open an issue, with the credential capped by `reader.ownerId`'s own access
   * (the person who asked for it). Absent in fakes that never open one.
   */
  createIssue?(
    reader: FactoryRepoReader,
    issue: { title: string; body: string; labels?: string[] },
  ): ResultAsync<{ number: number; url: string }, HostCallError>;
  /**
   * The issues opened since `since` (ISO time) by this deployment's own account
   * whose text carries `marker`, open or closed: what a server that stopped
   * before storing an issue's number looks for. Absent in fakes that never
   * open one.
   */
  markedIssues?(
    reader: FactoryRepoReader,
    marker: string,
    since: string,
  ): ResultAsync<MarkedIssue[], HostCallError>;
  /**
   * Close an issue as completed (or as `reason`), with the credential capped
   * by `reader.ownerId`'s own access. Absent in fakes that never close one.
   */
  closeIssue?(
    reader: FactoryRepoReader,
    issueNumber: number,
    reason?: 'completed' | 'not_planned',
  ): ResultAsync<void, HostCallError>;
}
