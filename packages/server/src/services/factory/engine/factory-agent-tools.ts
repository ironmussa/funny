/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * What an agent in a thread may do on the thread owner's issue factory
 * (openspec factory-agent-tools), behind the runner's data channel:
 *
 * - list the owner's runs in the thread's project, or read one in detail
 *   (its steps, triage, reviews, threads and the controls applied to it),
 * - retry, stop or mark one as done, or close the pull request of a replaced
 *   run, through the same control as the board,
 * - ask the member to approve merging a held high-risk change,
 * - send issues of the project's repository to the factory, through the same
 *   send as the board's Issues tab.
 *
 * Nothing here approves a merge: there is no code path from this module to
 * `approveMerge`. The actor is always the thread's owner as stored, and the
 * project is the thread's; the agent supplies a run id and nothing else.
 */
import {
  approvalGapFor,
  FACTORY_RUN_CONTROLS,
  factoryFlowNameSchema,
  factoryHoldReason,
  isFactoryRunSettled,
  MAX_ISSUES_PER_SEND,
  type FactorySubmitResult,
  type FactoryApprovalRequestState,
  type FactoryRunControl,
  type FactoryRunReasonKind,
  type FactoryRunState,
  type FactoryWaitReason,
  type FactorySpec,
} from '@funny/shared/contracts/factory';
import type { FactoryRunFinding } from '@funny/shared/contracts/factory-findings';
import type { FactoryMergeCheck } from '@funny/shared/contracts/factory-outcomes';
import { parseStoredJson } from '@funny/shared/json-validation';
import { and, asc, eq, gte, like } from 'drizzle-orm';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { db } from '../../../db/index.js';
import { activities, threads } from '../../../db/schema.js';
import { audit } from '../../../lib/audit.js';
import { log } from '../../../lib/logger.js';
import { projectRole } from '../../../lib/server-authorizer.js';
import { decideProjectAccess } from '../../../middleware/project-access.js';
import { sandboxThreadOfRunner } from '../../runner-scope.js';
import {
  LINEAGE_UNKNOWN,
  lineHasSteerShare,
  threadLineage,
  type ThreadLineage,
} from '../../thread-lineage.js';
import { createMergeChecksStore, mergeCheckView } from '../durability/index.js';
import { createFactoryGatesRepository } from '../gates/index.js';
import {
  createFactoryRunsRepository,
  createFindingsRepository,
  publicFinding,
  type FactoryRunView,
} from '../runs/index.js';
import { createFactorySettingsService } from '../settings/index.js';
import {
  createFactoryApprovalRequestsRepository,
  heldCommit,
  heldSpecRevision,
  specRequestKey,
  type FactoryApprovalRequestRecord,
} from './factory-approval-requests.js';
import {
  listFactoryRunSummaries,
  listUserFactories,
  resolveOwnedFactoryRun,
} from './factory-pulse-tools.js';
import { withRunOffers } from './factory-run-offers.js';
import { NO_FACTORY_RUN_WAIT_FACTS } from './factory-run-wait-facts.js';

/**
 * The controls an agent has: the board's, each a legal transition decided by
 * the run control, never a state the agent names. A merge approval and a
 * split (it opens issues) are not among them.
 */
export type AgentRunControl = Exclude<FactoryRunControl, 'approve-merge'>;
export const AGENT_RUN_CONTROLS: readonly AgentRunControl[] = FACTORY_RUN_CONTROLS.filter(
  (control): control is AgentRunControl => control !== 'approve-merge',
);

/** The controls a run offers that an agent may use. */
const agentControlsOf = (controls: readonly FactoryRunControl[]): AgentRunControl[] =>
  controls.filter((control): control is AgentRunControl => control !== 'approve-merge');

export type FactoryToolAction = 'list' | 'get' | AgentRunControl | 'request-approval' | 'send';

/** Whether a data-channel value names one of the agent's controls. */
export function isAgentRunControl(value: unknown): value is AgentRunControl {
  return AGENT_RUN_CONTROLS.some((control) => control === value);
}

export type FactoryToolError = {
  kind: 'refused' | 'not-found' | 'conflict' | 'storage';
  message: string;
};

/** The thread fields the access decision reads. */
export interface ToolThread {
  id: string;
  userId: string;
  projectId: string | null;
  isScratch: boolean;
  readOnly: boolean;
  runtime: string;
  source: string;
  /** The threads its text came from: the strictest refusal of any of them applies. */
  lineage: ThreadLineage;
}

/** How a family of owner tools names itself in its refusals. */
export interface OwnerToolWords {
  /** `The factory tools`. */
  tools: string;
  /** Why a thread the factory started is refused. */
  factoryThread: string;
  /** Why a write is refused from a thread shared for steering. */
  steerShared: string;
}

const FACTORY_TOOL_WORDS: OwnerToolWords = {
  tools: 'The factory tools',
  factoryThread: 'A thread the factory started cannot control the factory.',
  steerShared:
    'This thread is shared for steering, so its agent can only list the factory runs. Use the factory board.',
};

/**
 * Why a call of an owner's tool is refused from this thread, or null when it
 * is allowed: the one rule of the factory tools and of the issue tools
 * (openspec project-orchestrator-tools, D2). They are for a thread whose input
 * is its owner's: not a sandbox (anything in it is readable and steerable by
 * others), not a read-only role thread, not a thread the factory started (its
 * text comes from an issue), and, for a call that changes something
 * (`writes`), not a thread someone else may steer.
 */
export function ownerToolAccess(
  thread: ToolThread | null,
  writes: boolean,
  facts: {
    runnerOwnerId: string;
    sandboxRunner: boolean;
    steerShared: boolean;
    allowPulse?: boolean;
  },
  words: OwnerToolWords,
): string | null {
  if (!thread) return 'Thread not found.';
  if (thread.userId !== facts.runnerOwnerId) return 'Thread not found.';
  if (facts.sandboxRunner || thread.runtime === 'sandbox') {
    return `${words.tools} are not available in a sandbox thread.`;
  }
  if (thread.readOnly) return `${words.tools} are not available in a read-only thread.`;
  const isPulseAllowed = Boolean(facts.allowPulse) && thread.source === 'pulse';
  if ((thread.isScratch || !thread.projectId) && !isPulseAllowed) {
    return `${words.tools} need a thread in a project.`;
  }
  if ([thread.source, ...thread.lineage.sources].includes('factory')) return words.factoryThread;
  if (!thread.lineage.complete) return `${words.tools} are not available: ${LINEAGE_UNKNOWN}.`;
  if (writes && facts.steerShared) return words.steerShared;
  return null;
}

/** Why `action` of the factory tools is refused from this thread, or null when it is allowed. */
export function factoryToolAccess(
  thread: ToolThread | null,
  action: FactoryToolAction,
  facts: { runnerOwnerId: string; sandboxRunner: boolean; steerShared: boolean },
): string | null {
  const writes = action !== 'list' && action !== 'get';
  const allowPulse = action !== 'send';
  const refusal = ownerToolAccess(thread, writes, { ...facts, allowPulse }, FACTORY_TOOL_WORDS);
  if (refusal || !thread) return refusal;
  // An automation reads issues, logs and pages nobody checked, with nobody watching.
  return writes && [thread.source, ...thread.lineage.sources].includes('automation')
    ? 'A thread an automation started can only read the factory. Use the factory board, or a thread you start yourself.'
    : null;
}

/** A run as an agent sees it: state and reasons, no text written outside funny. */
export interface AgentRunSummary {
  id: string;
  issueNumber: number | null;
  prUrl: string | null;
  state: FactoryRunState;
  currentStep: string | null;
  waitReason: FactoryWaitReason | null;
  /** One line, at most 200 characters. */
  failureReason: string | null;
  /** The kind of `failureReason` (`high-risk`, `no-review`, `message`, …), or null. */
  reasonKind: FactoryRunReasonKind | null;
  /** The controls the run offers now, the ones an agent has (`funny_factory_control`). */
  controls: AgentRunControl[];
  /** Whether it waits on its open pull request to be merged or its comments acted on. */
  delivery: boolean;
  /** Why a member put it on hold, while it is `on_hold`; one line. */
  holdReason: string | null;
  risk: { level: string; headSha: string; reasons: string[]; changedLines: number | null } | null;
  /** The commit a member approved merging, or null. */
  approvedSha: string | null;
  /**
   * What changed since the commit a member approved, when the run is held
   * again on another one (openspec factory-merge-fewer-bounces, D2); else null.
   */
  sinceApproval: {
    approvedSha: string;
    lines: number | null;
    files: string[];
    moreFiles: number;
    newFiles: string[];
    newRiskKeys: string[];
  } | null;
  /** Whether it waits for a member's approval of a high-risk change. */
  awaitsApproval: boolean;
  /** Whether its spec draft waits for a member's approval (openspec factory-spec-stage). */
  awaitsSpecApproval: boolean;
  /** Its newest approval request, or null. */
  approvalRequest: {
    id: string;
    state: FactoryApprovalRequestState;
    kind: 'merge' | 'spec';
    sha: string;
    specRevision: number | null;
  } | null;
}

/** An open gate of a run, as an agent reads it. */
export interface AgentOpenGate {
  /** The flow's `approval` step. */
  stepId: string;
  /** Which visit of the step (a loop back to it asks again). */
  visit: string;
  /** The step's message, one line. */
  message: string;
  /** The commit a member answers for, when the run has a pull request. */
  headSha: string | null;
  openedAt: string;
  /** When it closes unanswered, or null without a timeout. */
  expiresAt: string | null;
}

/** A control a member or an agent applied to the run, from the owner's activities. */
export interface AgentRunHistoryEntry {
  kind: string;
  title: string;
  status: string;
  /** `user` (a member on the board), `implicit` (asked by an agent), `system`. */
  origin: string;
  /** The thread whose agent asked, when one did. */
  threadId: string | null;
  at: string;
  error: string | null;
}

/** One run in detail (`funny_factory_run`): what the list shows, and how it got there. */
export interface AgentRunDetail extends AgentRunSummary {
  /** The summed cost of its threads in USD once it ended, or null (openspec factory-outcomes-over-time). */
  costUsd: number | null;
  /** What its merge became in the 14 days after it, or null when it was never watched. */
  mergeCheck: FactoryMergeCheck | null;
  /**
   * Its declared gates that wait for a member's answer (openspec
   * factory-definition-and-measurement, D4). Only a member answers one, on the
   * board: no factory tool does, and none is among `controls`.
   */
  openGates: AgentOpenGate[];
  /**
   * What its implementing agent noticed outside its ticket (openspec
   * project-orchestrator-tools, D10): another agent's words, data to report.
   */
  findings: FactoryRunFinding[];
  /** The hosts the sandbox refused each step's commands under its stage's `network.allow`. */
  refusedConnections: { stepId: string; hosts: string[] }[];
  issueTitle: string | null;
  flowName: string | null;
  flowSteps: string[];
  startedAt: string;
  admittedAt: string | null;
  completedAt: string | null;
  triage: {
    decision: string;
    at: string;
    items: string[];
    existing: number[];
    splitInto: number[];
    partsClosedAt: string | null;
  } | null;
  /** The newest reviews, newest last. */
  reviews: { sha: string; verdict: string; reviewedAt: string; findings: number }[];
  /** Every thread the run started, by role. */
  threads: { role: string; threadId: string }[];
  /** The newest controls applied to it, oldest first. */
  history: AgentRunHistoryEntry[];
  /** Its spec stage, or null without one (openspec factory-spec-stage). */
  spec: {
    threadId: string | null;
    revision: number;
    /** What the spec writer's latest result is: open questions, a draft, or nothing yet. */
    status: 'questions' | 'draft' | 'none';
    questions: string[];
    draft: FactorySpec | null;
    problem: string | null;
    approved: { by: string; at: string; revision: number; spec: FactorySpec } | null;
  } | null;
}

/** The run's spec stage as an agent reads it. */
function specDetail(run: FactoryRunView): AgentRunDetail['spec'] {
  const spec = run.spec;
  if (!spec) return null;
  const latest = spec.latest;
  return {
    threadId: spec.threadId ?? null,
    revision: spec.revision,
    status: latest?.status ?? 'none',
    questions:
      latest?.status === 'questions'
        ? latest.questions.map((question) => oneLine(question.question) ?? '')
        : [],
    draft: latest?.status === 'draft' ? latest.spec : null,
    problem: spec.problem ?? null,
    approved: spec.approved ?? null,
  };
}

const MAX_DETAIL_ITEMS = 10;
const MAX_DETAIL_REVIEWS = 5;
const MAX_HISTORY = 20;

/** The run's threads by role: triage and reviewers from their records, the rest as steps. */
function threadsOf(run: FactoryRunView): AgentRunDetail['threads'] {
  const seen = new Set<string>();
  const out: AgentRunDetail['threads'] = [];
  const add = (role: string, threadId: string | undefined) => {
    if (!threadId || seen.has(threadId)) return;
    seen.add(threadId);
    out.push({ role, threadId });
  };
  add('triage', run.triage?.threadId);
  add('spec', run.spec?.threadId);
  for (const one of run.roleThreads) add(one.role, one.threadId);
  for (const review of run.reviews) add('review', review.threadId);
  for (const threadId of run.threadIds) add('step', threadId);
  return out;
}

function detail(
  run: FactoryRunView,
  history: AgentRunHistoryEntry[],
  siblings: readonly FactoryRunView[],
  read: {
    mergeCheck: FactoryMergeCheck | null;
    openGates: AgentOpenGate[];
    findings: FactoryRunFinding[];
  },
): AgentRunDetail {
  const triage = run.triage;
  return {
    ...summarize(run, undefined, siblings),
    costUsd: run.costUsd,
    mergeCheck: read.mergeCheck,
    openGates: read.openGates,
    findings: read.findings,
    refusedConnections: run.stepOptions.flatMap((step) =>
      step.refusedHosts?.length ? [{ stepId: step.stepId, hosts: step.refusedHosts }] : [],
    ),
    issueTitle: oneLine(run.issueTitle ?? null),
    flowName: run.flowName ?? null,
    flowSteps: run.flowSteps ?? [],
    startedAt: run.startedAt,
    admittedAt: run.admittedAt ?? null,
    completedAt: run.completedAt ?? null,
    triage: triage
      ? {
          decision: triage.decision,
          at: triage.at,
          items: (triage.items ?? []).slice(0, MAX_DETAIL_ITEMS).map((item) => oneLine(item) ?? ''),
          existing: triage.existing ?? [],
          splitInto: triage.splitInto ?? [],
          partsClosedAt: triage.partsClosedAt ?? null,
        }
      : null,
    spec: specDetail(run),
    reviews: run.reviews.slice(-MAX_DETAIL_REVIEWS).map((review) => ({
      sha: review.sha,
      verdict: review.verdict,
      reviewedAt: review.reviewedAt,
      findings: review.findings.length,
    })),
    threads: threadsOf(run),
    history: history.slice(-MAX_HISTORY).map((entry) => ({
      ...entry,
      title: oneLine(entry.title) ?? '',
      error: oneLine(entry.error),
    })),
  };
}

const RECENT_ENDED = 10;
const MAX_REASON = 200;

const oneLine = (text: string | null): string | null =>
  text === null ? null : text.replace(/\s+/g, ' ').trim().slice(0, MAX_REASON);

/** The held run's difference from the commit a member approved, without the free-text reason. */
function sinceApprovalOf(run: FactoryRunView): AgentRunSummary['sinceApproval'] {
  const gap = approvalGapFor(run.mergeApproval, heldCommit(run));
  if (!gap) return null;
  const { approvedSha, lines, files, moreFiles, newFiles, newRiskKeys } = gap;
  return { approvedSha, lines, files, moreFiles, newFiles, newRiskKeys };
}

/** The run's risk class as an agent sees it: each reason on one line. */
function riskSummary(risk: FactoryRunView['risk']): AgentRunSummary['risk'] {
  if (!risk) return null;
  return {
    level: risk.level,
    headSha: risk.headSha,
    reasons: risk.reasons.map((reason) => oneLine(reason) ?? ''),
    changedLines: risk.changedLines ?? null,
  };
}

/** The run's newest approval request, without its free text. */
function requestSummary(
  request: FactoryApprovalRequestRecord | undefined,
): AgentRunSummary['approvalRequest'] {
  if (!request) return null;
  const { id, state, kind, sha, specRevision } = request;
  return { id, state, kind, sha, specRevision };
}

/**
 * `run` as an agent sees it. `siblings` are runs of its factory: a newer run of
 * its issue among them replaced it (`close-replaced-pr`).
 */
function summarize(
  run: FactoryRunView,
  request: FactoryApprovalRequestRecord | undefined,
  siblings: readonly FactoryRunView[],
): AgentRunSummary {
  // The agent's summary carries no `activeWait`: it reads no merge lane.
  const offers = withRunOffers(run, siblings, NO_FACTORY_RUN_WAIT_FACTS);
  return {
    id: run.id,
    issueNumber: run.issueNumber,
    prUrl: run.prUrl,
    state: run.state,
    currentStep: run.currentStep,
    waitReason: run.waitReason,
    failureReason: oneLine(run.failureReason),
    reasonKind: offers.reason?.kind ?? null,
    controls: agentControlsOf(offers.controls),
    delivery: offers.delivery,
    holdReason: run.state === 'on_hold' ? oneLine(run.hold?.reason ?? null) : null,
    risk: riskSummary(run.risk),
    approvedSha: run.mergeApproval?.sha ?? null,
    sinceApproval: sinceApprovalOf(run),
    awaitsApproval: heldCommit(run) !== null,
    awaitsSpecApproval: heldSpecRevision(run) !== null,
    approvalRequest: requestSummary(request),
  };
}

/** A run's durability result as a reader sees it; null when never watched or unread. */
async function mergeCheckOf(runId: string): Promise<FactoryMergeCheck | null> {
  const rows = await createMergeChecksStore().forRuns([runId]);
  const row = rows.isOk() ? rows.value.get(runId) : undefined;
  return row ? mergeCheckView(row) : null;
}

/** A run's gates that wait for an answer; none when they cannot be read. */
async function openGatesOf(runId: string): Promise<AgentOpenGate[]> {
  const listed = await createFactoryGatesRepository().listForRun(runId);
  if (listed.isErr()) return [];
  return listed.value
    .filter((gate) => gate.state === 'open')
    .map((gate) => ({
      stepId: gate.stepId,
      visit: gate.visit,
      message: oneLine(gate.message) ?? '',
      headSha: gate.headSha,
      openedAt: gate.openedAt,
      expiresAt: gate.expiresAt,
    }));
}

async function findingsOf(runId: string): Promise<FactoryRunFinding[]> {
  const listed = await createFindingsRepository().listForRun(runId);
  return listed.isOk() ? listed.value.map(publicFinding) : [];
}

/** The runs worth an agent's attention: everything not settled, and the last few that are. */
function relevant(runs: FactoryRunView[]): FactoryRunView[] {
  const newestFirst = [...runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const open = newestFirst.filter((run) => !isFactoryRunSettled(run.state));
  const ended = newestFirst.filter((run) => isFactoryRunSettled(run.state)).slice(0, RECENT_ENDED);
  return [...open, ...ended];
}

export interface FactoryToolRequest {
  threadId: string;
  runnerId: string;
  /** The DB-recorded owner of the runner that asks. */
  runnerOwnerId: string;
}

type ControlRun = (
  action: AgentRunControl,
  userId: string,
  projectId: string,
  runId: string,
  threadId: string,
  reason?: string,
) => ResultAsync<FactoryRunView, { status: number; message: string }>;

export interface FactoryAgentToolsDeps {
  loadThread: (threadId: string) => Promise<ToolThread | null>;
  hasSteerShare: (threadId: string) => Promise<boolean>;
  sandboxThreadOfRunner: (runnerId: string) => Promise<string | null>;
  canSteer: (userId: string, projectId: string) => Promise<boolean>;
  factoryId: (userId: string, projectId: string) => ResultAsync<string | null, { message: string }>;
  runs: Pick<ReturnType<typeof createFactoryRunsRepository>, 'list' | 'get'>;
  requests: ReturnType<typeof createFactoryApprovalRequestsRepository>;
  /** The owner's factory activities about one issue since `since`, oldest first. */
  runHistory: (
    userId: string,
    projectId: string,
    issueNumber: number,
    since: string,
  ) => Promise<AgentRunHistoryEntry[]>;
  /** The board's run controls (audited, in the member's activities). */
  control: ControlRun;
  /** The Issues tab's send (audited, in the member's activities). */
  send: SendIssues;
  /** The flow the board's send picks by default, or null without a factory. */
  defaultFlow: (
    userId: string,
    projectId: string,
  ) => ResultAsync<string | null, { status: number; message: string }>;
}

type SendIssues = (
  userId: string,
  projectId: string,
  input: { issueNumbers: number[]; flowName: string },
  askedByThread: string,
) => ResultAsync<FactorySubmitResult, { status: number; message: string }>;

/** What an agent sends: issue numbers, and a flow when not the factory's default. */
const agentSendInput = z.object({
  issueNumbers: z.array(z.number().int().positive()).min(1).max(MAX_ISSUES_PER_SEND),
  flowName: factoryFlowNameSchema.optional(),
});

const storage = (error: { message: string }): FactoryToolError => ({
  kind: 'storage',
  message: error.message,
});
const refused = (message: string): FactoryToolError => ({ kind: 'refused', message });

/** A port failure as the agent reads it. */
const portFailure = (failure: { status: number; message: string }): FactoryToolError => {
  if (failure.status >= 500) return { kind: 'storage', message: failure.message };
  if (failure.status === 404) return { kind: 'not-found', message: failure.message };
  if (failure.status === 400) return refused(failure.message);
  return { kind: 'conflict', message: failure.message };
};
const RUN_NOT_FOUND: FactoryToolError = { kind: 'not-found', message: 'Run not found.' };
const NO_FACTORY: FactoryToolError = {
  kind: 'not-found',
  message:
    "The thread's owner has no issue factory in this project. Set it up on the factory board first.",
};
const NO_STEER =
  "The thread's owner no longer has contributor access to this project, so its factory cannot be controlled.";

/** The stored thread fields the owner-tool access decision reads. */
export async function loadThreadRow(threadId: string): Promise<ToolThread | null> {
  const [row] = await db
    .select({
      id: threads.id,
      userId: threads.userId,
      projectId: threads.projectId,
      isScratch: threads.isScratch,
      readOnly: threads.readOnly,
      runtime: threads.runtime,
      source: threads.source,
    })
    .from(threads)
    .where(eq(threads.id, threadId));
  if (!row) return null;
  return {
    ...row,
    projectId: row.projectId || null,
    isScratch: Boolean(row.isScratch),
    readOnly: Boolean(row.readOnly),
    lineage: await threadLineage(row.id),
  };
}

/**
 * The owner's factory activities about one issue in the project since the run
 * started: the board's and agents' controls, and what the factory recorded.
 */
/** The issue an activity's input names (`factory.*` kinds carry `issueNumber`). */
const activityIssueSchema = z.object({ issueNumber: z.number().int().optional() }).passthrough();

async function readRunHistory(
  userId: string,
  projectId: string,
  issueNumber: number,
  since: string,
): Promise<AgentRunHistoryEntry[]> {
  const rows = await db
    .select({
      kind: activities.kind,
      title: activities.title,
      status: activities.status,
      origin: activities.origin,
      threadId: activities.threadId,
      at: activities.startedAt,
      error: activities.error,
      input: activities.input,
    })
    .from(activities)
    .where(
      and(
        eq(activities.userId, userId),
        eq(activities.projectId, projectId),
        like(activities.kind, 'factory.%'),
        gte(activities.startedAt, since),
      ),
    )
    .orderBy(asc(activities.startedAt))
    .limit(500);
  const issueOf = (input: string): number | null => {
    const parsed = parseStoredJson(activityIssueSchema, input, 'activity input');
    return parsed.ok ? (parsed.value.issueNumber ?? null) : null;
  };
  return rows
    .filter((row) => issueOf(row.input) === issueNumber)
    .map(({ input: _input, ...entry }) => entry);
}

export function createFactoryAgentTools(deps: FactoryAgentToolsDeps) {
  const admittedMaybeProject = (
    request: FactoryToolRequest,
    action: FactoryToolAction,
  ): ResultAsync<{ userId: string; projectId: string | null }, FactoryToolError> =>
    ResultAsync.fromPromise(
      Promise.all([
        deps.loadThread(request.threadId),
        deps.sandboxThreadOfRunner(request.runnerId),
        deps.hasSteerShare(request.threadId),
      ]),
      (error) => storage(error instanceof Error ? error : new Error(String(error))),
    ).andThen(([thread, boundThread, steerShared]) => {
      const reason = factoryToolAccess(thread, action, {
        runnerOwnerId: request.runnerOwnerId,
        sandboxRunner: boundThread !== null,
        steerShared,
      });
      const allowNullProject = thread?.source === 'pulse' && action !== 'send';
      if (reason || !thread || (!thread.projectId && !allowNullProject)) {
        audit({
          action: 'factory.agent_tool_refused',
          actorId: request.runnerOwnerId,
          detail: `Factory tool ${action} refused: ${reason ?? 'no project'}`,
          meta: { threadId: request.threadId, runnerId: request.runnerId, tool: action },
        });
        return errAsync(refused(reason ?? 'The factory tools need a thread in a project.'));
      }
      return okAsync({ userId: thread.userId, projectId: thread.projectId ?? null });
    });

  const admitted = (request: FactoryToolRequest, action: FactoryToolAction) =>
    admittedMaybeProject(request, action).andThen(({ userId, projectId }) =>
      projectId
        ? okAsync({ userId, projectId })
        : errAsync(refused('The factory tools need a thread in a project.')),
    );

  const userFactories = (userId: string) => listUserFactories(userId, storage);
  const ownFactory = (userId: string, projectId: string) =>
    deps.factoryId(userId, projectId).mapErr(storage);
  const siblingsOf = (run: FactoryRunView): ResultAsync<FactoryRunView[], never> =>
    deps.runs.list(run.factoryId).orElse(() => okAsync([run]));

  const ownRun = (userId: string, projectId: string | null, runId: string) =>
    resolveOwnedFactoryRun(
      userId,
      projectId,
      runId,
      { ownFactory, getRun: (id) => deps.runs.get(id) },
      storage,
      storage,
      RUN_NOT_FOUND,
    );

  const steering = (userId: string, projectId: string): ResultAsync<true, FactoryToolError> =>
    ResultAsync.fromPromise(deps.canSteer(userId, projectId), (error) =>
      storage(error instanceof Error ? error : new Error(String(error))),
    ).andThen((can) =>
      can
        ? okAsync<true, FactoryToolError>(true)
        : errAsync<true, FactoryToolError>(refused(NO_STEER)),
    );

  const listRunsForFactoryId = (factoryId: string) =>
    listFactoryRunSummaries(
      factoryId,
      {
        listRuns: (id) => deps.runs.list(id),
        syncRequest: (id, run) => deps.requests.sync(id, run),
        listRequests: (id, limit) => deps.requests.listForFactory(id, limit),
        relevant,
        summarize,
      },
      storage,
    );

  return {
    /**
     * Whether the thread's owner has a factory in its project (or any project
     * for Pulse). The runner asks it when an agent starts, so the factory
     * tools are listed only then; it reads no run.
     */
    status(request: FactoryToolRequest): ResultAsync<{ factory: boolean }, FactoryToolError> {
      return admittedMaybeProject(request, 'list').andThen(({ userId, projectId }) =>
        projectId
          ? ownFactory(userId, projectId).map((factoryId) => ({ factory: factoryId !== null }))
          : userFactories(userId).map((factories) => ({ factory: factories.length > 0 })),
      );
    },
    /** The owner's runs in the thread's project (or across all factories for Pulse). */
    listRuns(
      request: FactoryToolRequest,
    ): ResultAsync<{ factory: boolean; runs: AgentRunSummary[] }, FactoryToolError> {
      return admittedMaybeProject(request, 'list').andThen(({ userId, projectId }) => {
        const noRuns: AgentRunSummary[] = [];
        if (projectId) {
          return ownFactory(userId, projectId).andThen((factoryId) => {
            if (!factoryId) return okAsync({ factory: false, runs: noRuns });
            return listRunsForFactoryId(factoryId).map((runs) => ({ factory: true, runs }));
          });
        }
        return userFactories(userId).andThen((factories) => {
          if (factories.length === 0) return okAsync({ factory: false, runs: noRuns });
          return ResultAsync.combine(factories.map((f) => listRunsForFactoryId(f.id))).map(
            (groups) => ({ factory: true, runs: groups.flat() }),
          );
        });
      });
    },

    /** One run of the owner's factory in the thread's project (or any project for Pulse). */
    getRun(
      request: FactoryToolRequest,
      runId: string,
    ): ResultAsync<AgentRunDetail, FactoryToolError> {
      return admittedMaybeProject(request, 'get').andThen(({ userId, projectId }) =>
        ownRun(userId, projectId, runId).andThen(({ run, projectId: runProjectId }) =>
          ResultAsync.fromPromise(
            run.issueNumber === null
              ? Promise.resolve([])
              : deps.runHistory(userId, runProjectId, run.issueNumber, run.startedAt),
            (error) => storage(error instanceof Error ? error : new Error(String(error))),
          ).andThen((history) =>
            siblingsOf(run).andThen((siblings) =>
              ResultAsync.fromSafePromise(
                Promise.all([mergeCheckOf(run.id), openGatesOf(run.id), findingsOf(run.id)]),
              ).map(([mergeCheck, openGates, findings]) =>
                detail(run, history, siblings, { mergeCheck, openGates, findings }),
              ),
            ),
          ),
        ),
      );
    },

    /**
     * Retry, stop, mark done, put on hold (with `reason`), release or close a
     * replaced PR, as the thread's owner, exactly as the board does.
     */
    controlRun(
      request: FactoryToolRequest,
      action: AgentRunControl,
      runId: string,
      reason?: string,
    ): ResultAsync<AgentRunSummary, FactoryToolError> {
      const holdReason = action === 'hold' ? factoryHoldReason.safeParse(reason ?? '') : null;
      if (holdReason && !holdReason.success) {
        return errAsync({
          kind: 'refused',
          message: 'Putting a run on hold needs a reason of at most 300 characters.',
        });
      }
      return admittedMaybeProject(request, action).andThen(({ userId, projectId }) =>
        ownRun(userId, projectId, runId).andThen(({ projectId: runProjectId }) =>
          steering(userId, runProjectId)
            .andThen(() =>
              deps
                .control(action, userId, runProjectId, runId, request.threadId, holdReason?.data)
                .mapErr<FactoryToolError>((failure) => ({
                  kind: failure.status === 404 ? 'not-found' : 'conflict',
                  message: failure.message,
                })),
            )
            .andThen((run) =>
              // A run that left its hold takes its pending request with it.
              deps.requests
                .sync(run.id, run)
                .mapErr(storage)
                .andThen(() => siblingsOf(run))
                .map((siblings) => summarize(run, undefined, siblings)),
            ),
        ),
      );
    },

    /**
     * Ask the member to approve merging a run held as high risk. Creates (or
     * finds) the request for the held commit and returns at once. The member
     * answers in the browser; this never records an approval.
     */
    requestApproval(
      request: FactoryToolRequest,
      runId: string,
    ): ResultAsync<
      { requestId: string; sha: string; state: FactoryApprovalRequestState; created: boolean },
      FactoryToolError
    > {
      return admitted(request, 'request-approval').andThen(({ userId, projectId }) =>
        steering(userId, projectId)
          .andThen(() => ownRun(userId, projectId, runId))
          .andThen(({ run, factoryId }) => {
            // A held high-risk commit, or a spec draft (asked for its revision):
            // either way the request approves nothing, the member does.
            const revision = heldSpecRevision(run);
            const sha = heldCommit(run) ?? (revision === null ? null : specRequestKey(revision));
            if (!sha) {
              return errAsync<
                FactoryApprovalRequestRecord & { created: boolean },
                FactoryToolError
              >({
                kind: 'conflict',
                message:
                  'This run is not waiting for an approval of a high-risk change or of a spec draft.',
              });
            }
            return deps.requests
              .ask({ runId: run.id, factoryId, projectId, threadId: request.threadId, sha })
              .mapErr(storage)
              .map(({ request: asked, created }) => {
                if (created) {
                  audit({
                    action: 'factory.approval_requested',
                    actorId: userId,
                    detail: `An agent asked to approve merging the factory run ${run.id} at ${sha}`,
                    meta: { projectId, runId: run.id, threadId: request.threadId, sha },
                  });
                  log.info('Factory merge approval requested by an agent', {
                    namespace: 'factory',
                    runId: run.id,
                    threadId: request.threadId,
                    sha,
                  });
                }
                return { ...asked, created };
              });
          })
          .map((asked) => ({
            requestId: asked.id,
            sha: asked.sha,
            state: asked.state,
            created: asked.created,
          })),
      );
    },

    /**
     * Send issues of the project's repository to the owner's factory, as the
     * owner, exactly as the Issues tab's send: each issue is queued or refused
     * with its reason. Without `flowName`, the flow the board picks by default.
     */
    sendIssues(
      request: FactoryToolRequest,
      input: { issueNumbers: readonly number[]; flowName?: string },
    ): ResultAsync<FactorySubmitResult & { flowName: string }, FactoryToolError> {
      const parsed = agentSendInput.safeParse({
        issueNumbers: [...input.issueNumbers],
        ...(input.flowName && { flowName: input.flowName }),
      });
      if (!parsed.success) {
        return errAsync(
          refused(
            `Send between 1 and ${MAX_ISSUES_PER_SEND} issue numbers (positive integers), and a flow name of lowercase letters, digits, ".", "_" and "-".`,
          ),
        );
      }
      const issueNumbers = [...new Set(parsed.data.issueNumbers)];
      return admitted(request, 'send').andThen(({ userId, projectId }) =>
        steering(userId, projectId)
          .andThen(() => ownFactory(userId, projectId))
          .andThen((factoryId) =>
            factoryId ? okAsync(factoryId) : errAsync<string, FactoryToolError>(NO_FACTORY),
          )
          .andThen(() =>
            parsed.data.flowName
              ? okAsync<string | null, FactoryToolError>(parsed.data.flowName)
              : deps.defaultFlow(userId, projectId).mapErr(portFailure),
          )
          .andThen((flowName) =>
            flowName ? okAsync(flowName) : errAsync<string, FactoryToolError>(NO_FACTORY),
          )
          .andThen((flowName) =>
            deps
              .send(userId, projectId, { issueNumbers, flowName }, request.threadId)
              .mapErr(portFailure)
              .map((result) => ({ ...result, flowName })),
          ),
      );
    },
  };
}

export type FactoryAgentTools = ReturnType<typeof createFactoryAgentTools>;

/** What the server knows of a calling thread and its owner, for the tools of the factory. */
export const liveThreadFacts: Pick<
  FactoryAgentToolsDeps,
  'loadThread' | 'hasSteerShare' | 'sandboxThreadOfRunner' | 'canSteer'
> = {
  loadThread: loadThreadRow,
  hasSteerShare: lineHasSteerShare,
  sandboxThreadOfRunner,
  canSteer: async (userId, projectId) =>
    (await decideProjectAccess(projectRole, 'steer', projectId, userId)) === null,
};

/** The production wiring, given the board's control and send (they live with the tRPC port). */
export function factoryAgentToolsWith(
  control: ControlRun,
  sending: Pick<FactoryAgentToolsDeps, 'send' | 'defaultFlow'>,
): FactoryAgentTools {
  const settings = createFactorySettingsService();
  return createFactoryAgentTools({
    ...liveThreadFacts,
    factoryId: (userId, projectId) => settings.factoryId(userId, projectId),
    runs: createFactoryRunsRepository(),
    requests: createFactoryApprovalRequestsRepository(),
    runHistory: readRunHistory,
    control,
    ...sending,
  });
}
