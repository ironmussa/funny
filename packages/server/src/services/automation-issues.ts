/**
 * The issues of an automation's findings (openspec repo-automations, D7).
 * The agent proposes them; the server opens them as the automation's owner,
 * within the owner's access to the repository.
 *
 * A finding gets at most one issue. Its row says when the issue was asked for
 * before the request leaves, and its number once GitHub answered; a row with
 * the first and not the second lost its answer, and its issue is looked for by
 * the marker in its text before anything else is decided.
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import {
  type AutomationIssues,
  type AutomationRunFailure,
  openIssueLimit,
} from '@funny/shared/contracts/automations';
import { err, ok, type Result } from 'neverthrow';

import type * as schema from '../db/schema.js';
import { log } from '../lib/logger.js';
import { hostFailure, type IssueHost, type IssueWriteRecord } from './agent-issues/agent-issues.js';
import { withAttribution } from './agent-issues/issue-text.js';
import {
  decideFindings,
  findingsOfRun,
  findingsWithoutAnswer,
  type GivenFinding,
  issueNumbersOf,
  listFindings,
} from './automation-findings-store.js';
import {
  findingId,
  harmlessText,
  issueMarker,
  issueMarkerPrefix,
  type IssueText,
  ISSUES_PER_RUN,
  markedFindings,
  parseIssueAnswer,
  permanentIssueText,
  permanentMarker,
  type ProposedIssue,
} from './automation-issue-answer.js';
import { getAutomation, updateAutomationRow } from './automation-repository.js';
import type { FactoryRepoReader, HostCallError, IssueTracker } from './factory/host/index.js';

export type Automation = typeof schema.automations.$inferSelect;

const ns = 'automation';
const LIST_PAGE = 100;
/** Open issues read to count the automation's own: a repository with more is not counted whole. */
const LIST_PAGES_MAX = 30;
/** GitHub's clock and this one may differ: an issue is looked for from a little earlier. */
const CLOCK_SPARE_MS = 5 * 60_000;

/** The host members opening issues needs. */
export type AutomationIssueHost = Pick<
  IssueHost,
  | 'resolveRepo'
  | 'listIssues'
  | 'getIssue'
  | 'createIssue'
  | 'commentOnIssue'
  | 'closeIssue'
  | 'reopenIssue'
> &
  Pick<IssueTracker, 'subIssues' | 'markedIssues'>;

export interface AutomationIssuesDeps {
  /** The host of this deployment's issues, or null when it has none. */
  host: () => AutomationIssueHost | null;
  /** Whether the owner may still act in the project. */
  mayWork: (userId: string, projectId: string) => Promise<boolean>;
  ownerName: (userId: string) => Promise<string>;
  record: (write: IssueWriteRecord) => Promise<void>;
  /** Record that the automation's permanent issue was closed: nothing under it is open. */
  recordClose: (
    automation: Pick<Automation, 'id' | 'name' | 'userId' | 'projectId'>,
    issueNumber: number,
  ) => Promise<void>;
  /** Send the owner's thread a follow-up, which runs its agent again. */
  askAgent: (userId: string, threadId: string, content: string) => Promise<Result<void, string>>;
  now?: () => Date;
}

/** The automation's repository, as its owner reaches it. */
export interface Repository {
  deps: AutomationIssuesDeps;
  automation: Automation;
  host: AutomationIssueHost;
  create: NonNullable<IssueTracker['createIssue']>;
  marked: NonNullable<IssueTracker['markedIssues']>;
  reader: FactoryRepoReader;
}

export const hostFailed = (error: HostCallError): string => hostFailure(error).message;
/** GitHub answers 410 for a deleted issue, 404 for one that never was. */
export const isGone = ({ kind }: HostCallError): boolean =>
  kind === 'not-found' || kind === 'invalid';
const nowIso = ({ now }: AutomationIssuesDeps): string => (now?.() ?? new Date()).toISOString();
const earlier = (at: string): string => new Date(Date.parse(at) - CLOCK_SPARE_MS).toISOString();

export async function reach(
  deps: AutomationIssuesDeps,
  automation: Automation,
): Promise<Result<Repository, string>> {
  const { userId, projectId } = automation;
  if (!(await deps.mayWork(userId, projectId))) {
    return err('its owner can no longer act in this project');
  }
  const host = deps.host();
  if (!host?.createIssue || !host.markedIssues) {
    return err('this deployment has no issue tracker connected');
  }
  const repo = await host.resolveRepo(userId, projectId);
  if (!repo) return err('the project has no GitHub repository that funny can reach');
  const { createIssue: create, markedIssues: marked } = host;
  const reader = { repo, ownerId: userId, projectId };
  return ok({ deps, automation, host, create, marked, reader });
}

/** Give their issue to the findings whose answer was lost, if it was opened. */
async function recoverLostIssues(repository: Repository): Promise<Result<void, string>> {
  const { automation, deps, marked, reader } = repository;
  const lost = await findingsWithoutAnswer(automation.id);
  const [since] = lost.flatMap(({ issueAskedAt }) => issueAskedAt ?? []).sort();
  if (!since) return ok(undefined);
  const found = await marked(reader, issueMarkerPrefix(automation.id), earlier(since));
  if (found.isErr()) return err(hostFailed(found.error));
  for (const issue of found.value) {
    const ids = new Set(markedFindings(automation.id, issue.body));
    const keys = lost.flatMap(({ key }) => (ids.has(findingId(key)) ? [key] : []));
    if (keys.length === 0) continue;
    await hang(repository, issue);
    await decideFindings(automation.id, keys, {
      issueNumber: issue.number,
      issueUrl: issue.url,
      handledAt: nowIso(deps),
    });
  }
  return ok(undefined);
}

/** Which of the automation's issues are open now. */
async function openIssuesOf({
  automation,
  host,
  reader,
}: Repository): Promise<Result<Set<number>, string>> {
  const own = new Set(await issueNumbersOf(automation.id));
  const open = new Set<number>();
  let cursor: string | undefined;
  for (let page = 0; own.size > 0 && page < LIST_PAGES_MAX; page++) {
    const listed = await host.listIssues(reader, { state: 'open', limit: LIST_PAGE, cursor });
    if (listed.isErr()) return err(hostFailed(listed.error));
    for (const { number } of listed.value.issues) if (own.has(number)) open.add(number);
    if (!listed.value.nextCursor) break;
    cursor = listed.value.nextCursor;
  }
  return ok(open);
}

/** The automation's open issues, and how many more it may open now. */
export interface IssueStanding {
  open: Set<number>;
  room: number;
  limit: number | null;
}

async function standingIn(
  repository: Repository,
  issues: AutomationIssues,
): Promise<Result<IssueStanding, string>> {
  const recovered = await recoverLostIssues(repository);
  if (recovered.isErr()) return err(recovered.error);
  const open = await openIssuesOf(repository);
  if (open.isErr()) return err(open.error);
  const limit = openIssueLimit(issues);
  const free = limit === null ? ISSUES_PER_RUN : Math.max(0, limit - open.value.size);
  return ok({ open: open.value, room: Math.min(ISSUES_PER_RUN, free), limit });
}

/** What the automation has open, asked before its findings are given to an agent. */
export async function issueStanding(
  deps: AutomationIssuesDeps,
  automation: Automation,
  issues: AutomationIssues,
): Promise<Result<IssueStanding, string>> {
  const repository = await reach(deps, automation);
  return repository.isErr() ? err(repository.error) : standingIn(repository.value, issues);
}

/** The stored permanent issue, open again if it was closed; null when it no longer exists. */
async function storedPermanentIssue(
  { host, reader }: Repository,
  number: number,
): Promise<Result<number | null, string>> {
  const found = await host.getIssue(reader, number);
  if (found.isErr()) {
    return isGone(found.error) ? ok(null) : err(hostFailed(found.error));
  }
  if (found.value.state !== 'closed') return ok(number);
  const reopened = await host.reopenIssue(reader, number);
  return reopened.isErr() ? err(hostFailed(reopened.error)) : ok(number);
}

/** Open one issue as the automation's owner, and record it in their activities. */
async function create(
  { automation, deps, create: open, reader }: Repository,
  issues: AutomationIssues,
  threadId: string,
  issue: IssueText,
): Promise<Result<{ number: number; url: string }, string>> {
  const name = await deps.ownerName(automation.userId);
  const created = await open(reader, {
    title: issue.title,
    body: `${withAttribution(issue.text, name, 'Opened')}\n\n${issue.marker}`,
    ...(issues.label && { labels: [issues.label] }),
  });
  const error = created.isErr() ? hostFailed(created.error) : undefined;
  await deps.record({
    kind: 'agent.issue_create',
    userId: automation.userId,
    projectId: automation.projectId,
    threadId,
    title: `Open issue "${issue.title.slice(0, 120)}" (automation "${automation.name.slice(0, 80)}")`,
    input: created.isOk() ? { issueNumber: created.value.number } : {},
    ...(error !== undefined && { error }),
  });
  return created.mapErr(hostFailed);
}

/** The permanent issue that already exists: the stored one, or one whose number was lost. */
async function knownPermanentIssue(
  repository: Repository,
  row: Pick<Repository['automation'], 'permanentIssue' | 'permanentIssueAskedAt'>,
): Promise<Result<number | null, string>> {
  const { automation, marked, reader } = repository;
  if (row.permanentIssue !== null) return storedPermanentIssue(repository, row.permanentIssue);
  if (row.permanentIssueAskedAt === null) return ok(null);
  const marker = permanentMarker(automation.id);
  const lost = await marked(reader, marker, earlier(row.permanentIssueAskedAt));
  if (lost.isErr()) return err(hostFailed(lost.error));
  const number = lost.value[0]?.number;
  if (number === undefined) return ok(null);
  await updateAutomationRow(automation.id, { permanentIssue: number });
  return ok(number);
}

/** The issue the automation's others hang from: the stored one, a lost one, or a new one. */
async function permanentIssue(
  repository: Repository,
  issues: AutomationIssues,
  threadId: string,
): Promise<Result<number, string>> {
  const { automation, deps } = repository;
  // The row as it is now: an earlier issue of this run may have made it.
  const row = (await getAutomation(automation.id)) ?? automation;
  const known = await knownPermanentIssue(repository, row);
  if (known.isErr()) return err(known.error);
  if (known.value !== null) return ok(known.value);
  await updateAutomationRow(automation.id, {
    permanentIssue: null,
    permanentIssueAskedAt: nowIso(deps),
  });
  const created = await create(repository, issues, threadId, permanentIssueText(automation));
  if (created.isErr()) return err(created.error);
  await updateAutomationRow(automation.id, { permanentIssue: created.value.number });
  return ok(created.value.number);
}

/**
 * Automations whose permanent issue may be closed and should not be, for the
 * next sweep to look at: funny asked to `close` it and does not know yet that
 * nothing under it is open, or a run could not `reopen` it.
 */
export const unsettledCloses = new Map<string, 'close' | 'reopen'>();

/**
 * Hang an issue from the permanent one, which is open when this ends: the sweep
 * may have closed it since the run saw it open (`automation-permanent-close.ts`).
 */
async function hang(repository: Repository, issue: { number: number }): Promise<void> {
  const { automation } = repository;
  const parent = (await getAutomation(automation.id))?.permanentIssue;
  if (!parent) return;
  await link(repository, parent, issue);
  // After the link: a sweep that closes later sees the new sub-issue.
  const open = await storedPermanentIssue(repository, parent);
  if (open.isOk()) return;
  unsettledCloses.set(automation.id, 'reopen');
  log.warn('The permanent issue of an automation could not be kept open', {
    namespace: ns,
    automationId: automation.id,
    issue: parent,
    error: open.error,
  });
}

/**
 * Make an issue a sub-issue of `parent`, or leave its link there when it cannot
 * be one. The issue exists either way, so a failure is only logged.
 */
async function link(
  { automation, host, reader }: Repository,
  parent: number,
  issue: { number: number },
): Promise<void> {
  const added = await host.subIssues?.add(reader, parent, issue.number);
  if (added?.isOk()) return;
  const said = await host.commentOnIssue(reader, parent, `#${issue.number}`);
  if (said.isOk() && !added) return;
  log.warn('An automation issue could not be made a sub-issue', {
    namespace: ns,
    automationId: automation.id,
    issue: issue.number,
    reason: added?.isErr() ? added.error.message : undefined,
    error: said.isErr() ? said.error.message : undefined,
  });
}

/** Open one proposed issue for `keys`; its number once every finding has it. */
async function openOne(
  repository: Repository,
  issues: AutomationIssues,
  threadId: string,
  proposed: ProposedIssue,
  keys: string[],
): Promise<Result<number, string>> {
  const { automation, deps } = repository;
  if (issues.mode === 'grouped') {
    const parent = await permanentIssue(repository, issues, threadId);
    if (parent.isErr()) return err(parent.error);
  }
  await decideFindings(automation.id, keys, { issueAskedAt: nowIso(deps) });
  const created = await create(repository, issues, threadId, {
    title: harmlessText(proposed.title).slice(0, 256),
    text: harmlessText(proposed.body),
    marker: issueMarker(automation.id, keys.map(findingId)),
  });
  if (created.isErr()) return err(created.error);
  if (issues.mode === 'grouped') await hang(repository, created.value);
  await decideFindings(automation.id, keys, {
    issueNumber: created.value.number,
    issueUrl: created.value.url,
    handledAt: nowIso(deps),
  });
  return ok(created.value.number);
}

export interface RunIssuesOutcome {
  status: 'completed' | 'failed';
  summary: string;
  /** What is wrong with the agent's answer, when that is why nothing was opened. */
  invalidAnswer?: string;
  /** Why it failed, when it is not its answer nor opening its issues. */
  failure?: AutomationRunFailure;
}

const numbersOf = (findings: readonly GivenFinding[]): number[] =>
  [...new Set(findings.flatMap(({ issueNumber }) => issueNumber ?? []))].sort((a, b) => a - b);

/** What the run's findings became, for its owner. */
async function outcomeOf(
  automation: Automation,
  runId: string,
  dismissed: number,
  problem: string | null,
): Promise<RunIssuesOutcome> {
  const findings = await findingsOfRun(automation.id, runId);
  const numbers = numbersOf(findings);
  const waiting = findings.filter(({ handledAt }) => handledAt === null).length;
  const parts = [
    ...(problem ? [`Its issues could not be opened: ${problem.replace(/\.$/, '')}.`] : []),
    ...(numbers.length > 0
      ? [`Issues opened: ${numbers.map((number) => `#${number}`).join(', ')}.`]
      : []),
    ...(dismissed > 0 ? [`Findings dismissed: ${dismissed}.`] : []),
    ...(waiting > 0 ? [`Findings left for a later run: ${waiting}.`] : []),
  ];
  return { status: problem ? 'failed' : 'completed', summary: parts.join(' ') };
}

/** Open what the agent proposed, while there is room. The problem that stopped it, or null. */
async function openProposed(
  repository: Repository,
  issues: AutomationIssues,
  run: { id: string; threadId: string },
  proposed: readonly ProposedIssue[],
): Promise<string | null> {
  const standing = await standingIn(repository, issues);
  if (standing.isErr()) return standing.error;
  // Read after the lost ones were found: an issue opened before a stop counts.
  const given = await findingsOfRun(repository.automation.id, run.id);
  const undecided = new Map(
    given.flatMap(({ key, handledAt }) => (handledAt ? [] : [[findingId(key), key] as const])),
  );
  let room = Math.min(standing.value.room, ISSUES_PER_RUN - numbersOf(given).length);
  for (const issue of proposed) {
    const keys = issue.findings.flatMap((id) => undecided.get(id) ?? []);
    if (keys.length === 0) continue;
    if (room <= 0) break;
    const opened = await openOne(repository, issues, run.threadId, issue, keys);
    if (opened.isErr()) return opened.error;
    room--;
  }
  return null;
}

/**
 * Turn the agent's last reply into issues. An answer that is not valid opens
 * nothing. Safe to repeat for the same run: what was decided stays. For a
 * `retried` run, a finding a later run took since is left to that one.
 */
export async function openRunIssues(
  deps: AutomationIssuesDeps,
  automation: Automation,
  issues: AutomationIssues,
  run: { id: string; threadId: string; retried?: boolean },
  reply: string | null,
): Promise<RunIssuesOutcome> {
  const given = await findingsOfRun(automation.id, run.id);
  const keyOf = new Map(given.map(({ key }) => [findingId(key), key]));
  const known = run.retried
    ? (await listFindings(automation.id)).map(({ key }) => findingId(key))
    : keyOf.keys();
  const answer = parseIssueAnswer(reply, new Set(known));
  if (answer.isErr()) {
    const summary = `No issue was opened: the agent's answer is not valid (${answer.error}).`;
    return { status: 'failed', summary, invalidAnswer: answer.error };
  }
  const { issues: proposed, dismissed } = answer.value;
  for (const { finding, reason } of dismissed) {
    const key = keyOf.get(finding);
    if (!key) continue;
    const dismissedReason = reason.slice(0, 500);
    await decideFindings(automation.id, [key], { dismissedReason, handledAt: nowIso(deps) });
  }
  let problem: string | null = null;
  if (proposed.length > 0) {
    const repository = await reach(deps, automation);
    problem = repository.isErr()
      ? repository.error
      : await openProposed(repository.value, issues, run, proposed);
  }
  return outcomeOf(automation, run.id, dismissed.length, problem);
}
