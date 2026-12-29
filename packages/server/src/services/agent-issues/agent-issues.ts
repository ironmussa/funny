/**
 * @domain subdomain: Agent Issues
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * The issues of a thread's project, as its agent works with them (openspec
 * project-orchestrator-tools): list and read them, open one, comment on it,
 * change its labels and blockers, close or reopen it. Every call acts as the
 * thread's OWNER, on the repository of the thread's OWN project, with the
 * deployment's GitHub App token capped by the owner's access. The agent names
 * an issue number and nothing else: no repository, no actor.
 *
 * Not a factory module: issues exist without a factory. It reads the owner's
 * factory to show each issue's run, and to refuse what only the factory's own
 * tools may do (its labels, closing an issue a run still works on).
 */
import { FACTORY_ON_HOLD_LABEL, type FactoryRunState } from '@funny/shared/contracts/factory';
import { isFactoryRunEnded } from '@funny/shared/contracts/factory-run-vocabulary';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import type { OwnerToolWords, ToolThread } from '../factory/engine/index.js';
import type {
  CodeHost,
  FactoryRepoReader,
  HostCallError,
  IssueListQuery,
  IssueTracker,
} from '../factory/host/index.js';
import { filterIssueText, withAttribution, type FilteredIssueText } from './issue-text.js';

export const ISSUE_TOOL_WORDS: OwnerToolWords = {
  tools: 'The issue tools',
  factoryThread:
    'A thread the factory started cannot use the issue tools: report what you found with funny_factory_report_finding instead.',
  steerShared: 'This thread is shared for steering, so its agent can only list and read issues.',
};

/** Writes one thread may make in an hour, all kinds together. */
const MAX_WRITES_PER_HOUR = 60;
/** Issues one thread may open in an hour. */
export const MAX_OPENED_PER_HOUR = 20;
const HOUR_MS = 60 * 60_000;
/** Issues one listing answers at most. */
const MAX_LIST_LIMIT = 50;

export type IssueToolError = {
  kind: 'refused' | 'not-found' | 'conflict' | 'unavailable' | 'storage';
  message: string;
};

export interface IssueToolRequest {
  threadId: string;
  runnerId: string;
  /** The DB-recorded owner of the runner that asks. */
  runnerOwnerId: string;
}

/** The owner's factory in the project, as the issue tools read it. */
export interface OwnerFactory {
  /** The label that admits an issue. */
  readyLabel: string;
  /** What a lane's label starts with (`lane:`); empty when lanes are off. */
  laneLabelPrefix: string;
  /** Its runs that have an issue, newest first. */
  runs: Array<{ id: string; issueNumber: number; state: FactoryRunState }>;
}

/** The labels one factory manages. */
export type FactoryLabels = Pick<OwnerFactory, 'readyLabel' | 'laneLabelPrefix'>;

/** The kinds of activity the issue tools record (one row per write). */
export type IssueWriteKind = 'agent.issue_create' | 'agent.issue_comment' | 'agent.issue_update';

/** One write, as recorded in the owner's activities. */
export interface IssueWriteRecord {
  userId: string;
  projectId: string;
  threadId: string;
  kind: IssueWriteKind;
  title: string;
  input: { issueNumber?: number; changes?: string[]; findingId?: string };
  error?: string;
}

/** The host members the issue tools use. */
export type IssueHost = Pick<
  IssueTracker,
  | 'listIssues'
  | 'getIssue'
  | 'issueText'
  | 'dependencies'
  | 'createIssue'
  | 'closeIssue'
  | 'commentOnIssue'
  | 'editLabels'
  | 'reopenIssue'
> &
  Pick<CodeHost, 'resolveRepo'>;

export interface AgentIssuesDeps {
  loadThread: (threadId: string) => Promise<ToolThread | null>;
  hasSteerShare: (threadId: string) => Promise<boolean>;
  sandboxThreadOfRunner: (runnerId: string) => Promise<string | null>;
  /** The decision of the factory tools, worded for the issue tools. */
  access: (
    thread: ToolThread | null,
    writes: boolean,
    facts: { runnerOwnerId: string; sandboxRunner: boolean; steerShared: boolean },
  ) => string | null;
  canSteer: (userId: string, projectId: string) => Promise<boolean>;
  /** The host of this deployment's issues, or null when it has none. */
  host: () => IssueHost | null;
  /** The owner's factory in the project, or null without one. */
  ownerFactory: (userId: string, projectId: string) => Promise<OwnerFactory | null>;
  /** The labels of every factory of the project, whoever's: each works on the same issues. */
  projectFactoryLabels: (projectId: string) => Promise<FactoryLabels[]>;
  /** How the owner is named on what an agent writes for them. */
  ownerName: (userId: string) => Promise<string>;
  /** The issue writes the thread made since `since` (ISO), oldest first. */
  recentWrites: (
    threadId: string,
    since: string,
  ) => Promise<Array<{ kind: IssueWriteKind; at: string }>>;
  record: (write: IssueWriteRecord) => Promise<void>;
  /** A run's findings, for opening an issue from one (openspec project-orchestrator-tools, D9). */
  findings: FindingIssues;
  now?: () => number;
}

/** A finding a claim won: open its issue now. */
export interface ClaimedFinding {
  id: string;
  kind: string;
  /** The run it was reported on: its issue and pull request, for the new issue's link. */
  run: { id: string; issueNumber: number | null; prUrl: string | null };
}

/** The outcome of claiming a finding to open its issue. */
export type FindingClaimOutcome =
  | { kind: 'won'; finding: ClaimedFinding }
  /** Already opened (with its number), being opened (null), or not open any more. */
  | { kind: 'taken'; issueNumber: number | null; state: string };

/** The findings store, as the issue tools use it. */
export interface FindingIssues {
  /** Claims an open finding of the owner's factory in the project; not-found for any other. */
  claim(
    userId: string,
    projectId: string,
    findingId: string,
  ): ResultAsync<FindingClaimOutcome, IssueToolError>;
  settle(findingId: string, issueNumber: number): ResultAsync<boolean, IssueToolError>;
  release(findingId: string): ResultAsync<boolean, IssueToolError>;
}

/** An issue of a listing, as an agent reads it. */
export interface AgentIssueSummary {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  labels: string[];
  assignees: string[];
  updatedAt: string;
  /** The owner's factory run for it (the newest), or null when it has none. */
  factoryRun: { id: string; state: FactoryRunState } | null;
  /** Its open blockers; null when the tracker could not say. */
  openBlockers: number[] | null;
}

export interface AgentIssueList {
  issues: AgentIssueSummary[];
  nextCursor: string | null;
  /** False on a tracker without dependencies between issues. */
  blockersAvailable: boolean;
  /** Whether the owner has a factory in the project. */
  factory: boolean;
}

export interface AgentIssueDetail extends FilteredIssueText {
  number: number;
  url: string;
  state: 'open' | 'closed';
  labels: string[];
  factoryRun: { id: string; state: FactoryRunState } | null;
}

export interface IssueChanges {
  addLabels?: string[];
  removeLabels?: string[];
  addBlockers?: number[];
  removeBlockers?: number[];
  close?: { reason: 'completed' | 'not_planned'; comment: string };
  reopen?: boolean;
}

const refused = (message: string): IssueToolError => ({ kind: 'refused', message });
const storage = (error: Error): IssueToolError => ({ kind: 'storage', message: error.message });

const NO_HOST = refused(
  'This deployment has no issue tracker connected, so the issue tools cannot reach the repository.',
);
const NO_REPO = refused(
  "The thread's project has no GitHub repository the issue tools can reach (its remote is not on GitHub).",
);

/** A host failure as the agent reads it: what happened and what to do. */
export function hostFailure(error: HostCallError): IssueToolError {
  switch (error.kind) {
    case 'no-access':
      return refused(
        "No GitHub credential for this repository: the deployment's GitHub App is not installed on it, " +
          "or the thread's owner has no access to it. Ask a member to install the GitHub App on the repository.",
      );
    case 'forbidden':
      return refused(
        "GitHub refused the change: the thread's owner lacks write access to the repository" +
          (error.detail ? ` (${error.detail})` : '.'),
      );
    case 'not-found':
      return { kind: 'not-found', message: 'Issue not found in the repository.' };
    case 'invalid':
      return refused(`GitHub rejected the request: ${error.detail ?? error.message}`);
    case 'conflict':
      return { kind: 'conflict', message: error.detail ?? error.message };
    case 'rate-limited':
      return {
        kind: 'unavailable',
        message: `GitHub's rate limit is used up${error.resetAt ? ` until ${error.resetAt}` : ''}. Try again later.`,
      };
    case 'transient':
      return { kind: 'unavailable', message: 'GitHub did not answer. Try again later.' };
  }
}

/** The factory's labels, which only the factory's tools change. */
function managedLabel(label: string, factory: FactoryLabels): string | null {
  const name = label.toLowerCase();
  if (name === factory.readyLabel.toLowerCase()) {
    return `"${label}" is the factory's ready label: send the issue with funny_factory_send_issues instead.`;
  }
  if (name === FACTORY_ON_HOLD_LABEL) {
    return `"${label}" is the factory's on-hold label: put a run on hold or release it with funny_factory_control instead.`;
  }
  const prefix = factory.laneLabelPrefix.toLowerCase();
  if (prefix && name.startsWith(prefix)) {
    return `"${label}" is a factory lane's label: the lane an issue runs in is chosen when it is sent, on the factory board.`;
  }
  return null;
}

/** The newest run of the owner's factory for each issue. */
function runsByIssue(factory: OwnerFactory | null) {
  const latest = new Map<number, { id: string; state: FactoryRunState }>();
  for (const run of factory?.runs ?? []) {
    if (!latest.has(run.issueNumber)) latest.set(run.issueNumber, { id: run.id, state: run.state });
  }
  return latest;
}

const describeChanges = (changes: IssueChanges): string[] => [
  ...(changes.addLabels ?? []).map((l) => `+label ${l}`),
  ...(changes.removeLabels ?? []).map((l) => `-label ${l}`),
  ...(changes.addBlockers ?? []).map((n) => `+blocked by #${n}`),
  ...(changes.removeBlockers ?? []).map((n) => `-blocked by #${n}`),
  ...(changes.close ? [`close ${changes.close.reason}`] : []),
  ...(changes.reopen ? ['reopen'] : []),
];

interface Admitted {
  userId: string;
  projectId: string;
  threadId: string;
  host: IssueHost;
  reader: FactoryRepoReader;
}

/** The body, with where the finding was reported. */
function withFindingLink(body: string, finding: ClaimedFinding | null): string {
  if (!finding) return body;
  const where = [
    finding.run.issueNumber !== null ? `#${finding.run.issueNumber}` : null,
    finding.run.prUrl,
  ]
    .filter((part) => part !== null)
    .join(', ');
  return `${body.trimEnd()}\n\nReported by the factory run ${finding.run.id}${where ? ` (${where})` : ''} as a ${finding.kind} finding.`;
}

/** The answer to a claim another call won: the issue it opened, or why there is none. */
function takenAnswer(
  a: { reader: FactoryRepoReader },
  claim: Extract<FindingClaimOutcome, { kind: 'taken' }>,
): ResultAsync<{ number: number; url: string; alreadyOpened: boolean }, IssueToolError> {
  if (claim.issueNumber !== null) {
    return okAsync({
      number: claim.issueNumber,
      url: `https://github.com/${a.reader.repo}/issues/${claim.issueNumber}`,
      alreadyOpened: true,
    });
  }
  return errAsync({
    kind: 'conflict',
    message:
      claim.state === 'dismissed'
        ? 'This finding was dismissed: no issue is opened from it.'
        : 'An issue for this finding is being opened right now. Read the run again in a minute.',
  });
}

// The service is one closure over its dependencies, like the factory's tools.
// eslint-disable-next-line max-lines-per-function
export function createAgentIssues(deps: AgentIssuesDeps) {
  const now = deps.now ?? Date.now;

  const tryAsync = <T>(work: () => Promise<T>): ResultAsync<T, IssueToolError> =>
    ResultAsync.fromPromise(work(), (error) =>
      storage(error instanceof Error ? error : new Error(String(error))),
    );

  /** The thread's owner, project, host and repository, once the call is allowed. */
  const admitted = (
    request: IssueToolRequest,
    writes: boolean,
  ): ResultAsync<Admitted, IssueToolError> =>
    tryAsync(() =>
      Promise.all([
        deps.loadThread(request.threadId),
        deps.sandboxThreadOfRunner(request.runnerId),
        deps.hasSteerShare(request.threadId),
      ]),
    )
      .andThen(([thread, boundThread, steerShared]) => {
        const reason = deps.access(thread, writes, {
          runnerOwnerId: request.runnerOwnerId,
          sandboxRunner: boundThread !== null,
          steerShared,
        });
        if (reason || !thread?.projectId) {
          return errAsync<{ userId: string; projectId: string }, IssueToolError>(
            refused(reason ?? `${ISSUE_TOOL_WORDS.tools} need a thread in a project.`),
          );
        }
        return okAsync({ userId: thread.userId, projectId: thread.projectId });
      })
      .andThen(({ userId, projectId }) =>
        writes
          ? tryAsync(() => deps.canSteer(userId, projectId)).andThen((can) =>
              can
                ? okAsync({ userId, projectId })
                : errAsync(
                    refused(
                      "The thread's owner no longer has contributor access to this project, so its issues cannot be changed from here.",
                    ),
                  ),
            )
          : okAsync({ userId, projectId }),
      )
      .andThen(({ userId, projectId }) => {
        const host = deps.host();
        if (!host) return errAsync<Admitted, IssueToolError>(NO_HOST);
        return tryAsync(() => host.resolveRepo(userId, projectId)).andThen((repo) =>
          repo
            ? okAsync<Admitted, IssueToolError>({
                userId,
                projectId,
                threadId: request.threadId,
                host,
                reader: { repo, ownerId: userId, projectId },
              })
            : errAsync<Admitted, IssueToolError>(NO_REPO),
        );
      });

  const factoryOf = (a: Admitted) => tryAsync(() => deps.ownerFactory(a.userId, a.projectId));

  /** Refused when the thread is past a bound; `opens` when the write opens an issue. */
  const withinBounds = (threadId: string, opens: boolean): ResultAsync<true, IssueToolError> => {
    const since = new Date(now() - HOUR_MS).toISOString();
    return tryAsync(() => deps.recentWrites(threadId, since)).andThen((writes) => {
      const lift = (rows: Array<{ at: string }>, max: number) => {
        const oldest = rows[rows.length - max];
        const at = oldest ? new Date(Date.parse(oldest.at) + HOUR_MS).toISOString() : 'soon';
        return at;
      };
      const opened = writes.filter((w) => w.kind === 'agent.issue_create');
      if (opens && opened.length >= MAX_OPENED_PER_HOUR) {
        return errAsync<true, IssueToolError>(
          refused(
            `This thread opened ${MAX_OPENED_PER_HOUR} issues in the last hour, the most it may. ` +
              `It can open another at ${lift(opened, MAX_OPENED_PER_HOUR)}.`,
          ),
        );
      }
      if (writes.length >= MAX_WRITES_PER_HOUR) {
        return errAsync<true, IssueToolError>(
          refused(
            `This thread made ${MAX_WRITES_PER_HOUR} issue changes in the last hour, the most it may. ` +
              `It can make another at ${lift(writes, MAX_WRITES_PER_HOUR)}.`,
          ),
        );
      }
      return okAsync<true, IssueToolError>(true);
    });
  };

  /** Records the write (success or failure) and hands its result on. */
  const recorded = <T>(
    a: Admitted,
    write: Omit<IssueWriteRecord, 'userId' | 'projectId' | 'threadId'>,
    result: ResultAsync<T, IssueToolError>,
    issueOf?: (value: T) => number,
  ): ResultAsync<T, IssueToolError> => {
    const note = (input: IssueWriteRecord['input'], error?: string) =>
      ResultAsync.fromSafePromise(
        deps
          .record({
            ...write,
            userId: a.userId,
            projectId: a.projectId,
            threadId: a.threadId,
            input,
            ...(error !== undefined && { error }),
          })
          .catch(() => undefined),
      );
    return result
      .andThen((value) =>
        note(issueOf ? { ...write.input, issueNumber: issueOf(value) } : write.input).map(
          () => value,
        ),
      )
      .orElse((error) =>
        note(write.input, error.message).andThen(() => errAsync<T, IssueToolError>(error)),
      );
  };

  const refuseManaged = (
    a: Admitted,
    labels: readonly string[],
  ): ResultAsync<true, IssueToolError> => {
    if (labels.length === 0) return okAsync(true);
    return tryAsync(() => deps.projectFactoryLabels(a.projectId)).andThen((factories) => {
      for (const label of labels) {
        for (const factory of factories) {
          const reason = managedLabel(label, factory);
          if (reason) return errAsync(refused(`Label change refused. ${reason}`));
        }
      }
      return okAsync<true, IssueToolError>(true);
    });
  };

  const ownerName = (a: Admitted) => tryAsync(() => deps.ownerName(a.userId));

  return {
    /** A page of the repository's issues, with each one's factory run and open blockers. */
    list(
      request: IssueToolRequest,
      query: Omit<IssueListQuery, 'limit'> & { limit?: number },
    ): ResultAsync<AgentIssueList, IssueToolError> {
      return admitted(request, false).andThen((a) =>
        a.host
          .listIssues(a.reader, {
            ...query,
            limit: Math.min(Math.max(query.limit ?? 30, 1), MAX_LIST_LIMIT),
          })
          .mapErr(hostFailure)
          .andThen((page) =>
            factoryOf(a).andThen((factory) => {
              const runs = runsByIssue(factory);
              const links = a.host.dependencies;
              const blockersOf = (issue: { number: number; state: string }) =>
                !links || issue.state !== 'open'
                  ? okAsync<number[] | null, never>(null)
                  : links
                      .blockers(a.reader, issue.number)
                      .map((blockers): number[] | null =>
                        blockers
                          .filter((b) => b.open && b.repo === a.reader.repo.toLowerCase())
                          .map((b) => b.number),
                      )
                      .orElse(() => okAsync<number[] | null, never>(null));
              return ResultAsync.combine(page.issues.map(blockersOf)).map((blockers) => ({
                issues: page.issues.map((issue, i) => ({
                  ...issue,
                  factoryRun: runs.get(issue.number) ?? null,
                  openBlockers: blockers[i] ?? null,
                })),
                nextCursor: page.nextCursor,
                blockersAvailable: links !== null,
                factory: factory !== null,
              }));
            }),
          ),
      );
    },

    /** One issue: the text writers of the repository wrote, and how much was left out. */
    read(
      request: IssueToolRequest,
      issueNumber: number,
    ): ResultAsync<AgentIssueDetail, IssueToolError> {
      return admitted(request, false).andThen((a) =>
        ResultAsync.combine([
          a.host.getIssue(a.reader, issueNumber).mapErr(hostFailure),
          a.host.issueText(a.reader, issueNumber).mapErr(hostFailure),
        ] as const).andThen(([issue, text]) => {
          if (issue.pullRequest) {
            return errAsync<AgentIssueDetail, IssueToolError>({
              kind: 'not-found',
              message: `#${issueNumber} is a pull request, not an issue.`,
            });
          }
          return factoryOf(a).map((factory) => ({
            ...filterIssueText(text),
            number: issue.number,
            url: issue.url,
            state: issue.state ?? 'open',
            labels: issue.labels ?? [],
            factoryRun: runsByIssue(factory).get(issue.number) ?? null,
          }));
        }),
      );
    },

    /**
     * Open an issue, with the line naming funny and the owner. With
     * `findingId`, from a run's finding: the finding is claimed first, so the
     * same finding never opens two issues; a failed open releases it.
     */
    create(
      request: IssueToolRequest,
      issue: { title: string; body: string; labels?: string[]; findingId?: string },
    ): ResultAsync<{ number: number; url: string; alreadyOpened?: boolean }, IssueToolError> {
      return admitted(request, true).andThen((a) => {
        const create = a.host.createIssue;
        if (!create) return errAsync(refused('This deployment cannot open issues.'));
        const open = (finding: ClaimedFinding | null) =>
          ownerName(a).andThen((name) =>
            recorded(
              a,
              {
                kind: 'agent.issue_create',
                title: `Open issue "${issue.title.slice(0, 120)}" (asked by an agent)`,
                input: finding ? { findingId: finding.id } : {},
              },
              create(a.reader, {
                title: issue.title,
                body: withAttribution(withFindingLink(issue.body, finding), name, 'Opened'),
                ...(issue.labels && issue.labels.length > 0 && { labels: issue.labels }),
              }).mapErr(hostFailure),
              (created) => created.number,
            ),
          );
        const checked = withinBounds(a.threadId, true).andThen(() =>
          refuseManaged(a, issue.labels ?? []),
        );
        const findingId = issue.findingId;
        if (!findingId) return checked.andThen(() => open(null));
        return checked
          .andThen(() => deps.findings.claim(a.userId, a.projectId, findingId))
          .andThen((claim) => {
            if (claim.kind === 'taken') return takenAnswer(a, claim);
            return open(claim.finding)
              .andThen((created) =>
                deps.findings.settle(findingId, created.number).map(() => created),
              )
              .orElse((error) =>
                deps.findings
                  .release(findingId)
                  .orElse(() => okAsync(false))
                  .andThen(() => errAsync<{ number: number; url: string }, IssueToolError>(error)),
              );
          });
      });
    },

    /** Comment on an issue, with the line naming funny and the owner. */
    comment(
      request: IssueToolRequest,
      issueNumber: number,
      body: string,
    ): ResultAsync<{ issueNumber: number }, IssueToolError> {
      return admitted(request, true).andThen((a) =>
        withinBounds(a.threadId, false)
          .andThen(() => ownerName(a))
          .andThen((name) =>
            recorded(
              a,
              {
                kind: 'agent.issue_comment',
                title: `Comment on #${issueNumber} (asked by an agent)`,
                input: { issueNumber },
              },
              a.host
                .commentOnIssue(a.reader, issueNumber, withAttribution(body, name, 'Written'))
                .mapErr(hostFailure)
                .map(() => ({ issueNumber })),
            ),
          ),
      );
    },

    /** Change an issue's labels and blockers, close or reopen it. */
    update(
      request: IssueToolRequest,
      issueNumber: number,
      changes: IssueChanges,
    ): ResultAsync<{ issueNumber: number; applied: string[] }, IssueToolError> {
      const applied = describeChanges(changes);
      if (applied.length === 0) return errAsync(refused('Nothing to change.'));
      if (changes.close && changes.reopen) {
        return errAsync(refused('An issue cannot be closed and reopened in one call.'));
      }
      return admitted(request, true).andThen((a) => {
        const links = a.host.dependencies;
        if ((changes.addBlockers?.length || changes.removeBlockers?.length) && !links) {
          return errAsync(
            refused(
              "This repository's tracker has no dependencies between issues, so blockers cannot be changed.",
            ),
          );
        }
        const close = a.host.closeIssue;
        if (changes.close && !close)
          return errAsync(refused('This deployment cannot close issues.'));
        return withinBounds(a.threadId, false)
          .andThen(() =>
            refuseManaged(a, [...(changes.addLabels ?? []), ...(changes.removeLabels ?? [])]),
          )
          .andThen(() => factoryOf(a))
          .andThen((factory) => {
            const run = runsByIssue(factory).get(issueNumber);
            if (changes.close && run && !isFactoryRunEnded(run.state)) {
              return errAsync<true, IssueToolError>(
                refused(
                  `Issue #${issueNumber} has a factory run that has not ended (${run.id}, ${run.state}). ` +
                    'Stop it first with funny_factory_control (action stop), then close the issue.',
                ),
              );
            }
            return okAsync<true, IssueToolError>(true);
          })
          .andThen(() => ownerName(a))
          .andThen((name) => {
            const steps: Array<() => ResultAsync<void, HostCallError>> = [];
            if (changes.addLabels?.length || changes.removeLabels?.length) {
              steps.push(() =>
                a.host.editLabels(a.reader, issueNumber, {
                  add: changes.addLabels ?? [],
                  remove: changes.removeLabels ?? [],
                }),
              );
            }
            for (const blocker of changes.addBlockers ?? []) {
              steps.push(() => links!.addBlocker(a.reader, issueNumber, blocker));
            }
            for (const blocker of changes.removeBlockers ?? []) {
              steps.push(() => links!.removeBlocker(a.reader, issueNumber, blocker));
            }
            if (changes.close) {
              const { reason, comment } = changes.close;
              steps.push(() =>
                a.host.commentOnIssue(
                  a.reader,
                  issueNumber,
                  withAttribution(comment, name, 'Written'),
                ),
              );
              steps.push(() => close!(a.reader, issueNumber, reason));
            }
            if (changes.reopen) steps.push(() => a.host.reopenIssue(a.reader, issueNumber));
            const run = steps.reduce<ResultAsync<void, HostCallError>>(
              (chain, step) => chain.andThen(step),
              okAsync(undefined),
            );
            return recorded(
              a,
              {
                kind: 'agent.issue_update',
                title: `Change #${issueNumber}: ${applied.join(', ').slice(0, 150)} (asked by an agent)`,
                input: { issueNumber, changes: applied.slice(0, 40) },
              },
              run.mapErr(hostFailure).map(() => ({ issueNumber, applied })),
            );
          });
      });
    },
  };
}

export type AgentIssues = ReturnType<typeof createAgentIssues>;
