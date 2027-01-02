/**
 * Automation run completion. Called when a runner persists a terminal status
 * for a thread (`data-message-handlers.ts` → `notifyTerminalStatusPersisted`) — the
 * durable "thread finished" signal — so runs complete without polling and
 * without the owner having a browser open.
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import { OPEN_AUTOMATION_RUN_STATES } from '@funny/shared/automation-run-machine';
import {
  AUTOMATION_FAILED_EVENT,
  type AutomationFailedEventData,
} from '@funny/shared/contracts/automation-failed';
import type { AutomationRunFailure } from '@funny/shared/contracts/automations';
import { errorMessage } from '@funny/shared/errors';
import { and, desc, eq, inArray, isNotNull, notInArray } from 'drizzle-orm';
import { err, ok, type Result } from 'neverthrow';

import { db, dbAll, dbGet, dbRun } from '../db/index.js';
import * as schema from '../db/schema.js';
import { log } from '../lib/logger.js';
import { findingsOfRun, markFindingsHandled } from './automation-findings-store.js';
import { answerAgainPrompt, storedIssues } from './automation-issue-answer.js';
import { liveIssueDeps } from './automation-issues-live.js';
import {
  type AutomationIssuesDeps,
  openRunIssues,
  type RunIssuesOutcome,
} from './automation-issues.js';
import * as automationRepo from './automation-repository.js';
import { clearRunWorkspace, workspaceFailure } from './automation-workspace.js';
import { relayToUser } from './browser-events.js';
import { saveThreadEvent } from './thread-event-repository.js';
import { lineHasSteerShare } from './thread-lineage.js';

const SUMMARY_MAX_CHARS = 500;

/**
 * End a run, once: the first end wins, and only it is announced to the owner.
 * A completed run whose agent ran has findings to review and has handled the
 * ones it was given (unless `decided`: their issues say which); one that ended after its check has none, and does not
 * wait for review. A failure is also said in the run's thread, unless the
 * thread itself failed (`shownByThread`) and says why. `run.threadId` is null
 * when its agent never started, though its thread may exist: that one is removed.
 * `failure` is why it failed, or null. One that was `interrupted` can go on
 * (`onAutomationThreadTerminal`).
 */
export async function endRun(
  automation: { id: string; userId: string },
  run: { id: string; threadId: string | null },
  status: 'completed' | 'failed',
  end: {
    summary: string;
    failure: AutomationRunFailure | null;
    at?: Date;
    decided?: boolean;
    shownByThread?: boolean;
  },
): Promise<boolean> {
  const hasFindings = status === 'completed' && run.threadId !== null;
  const summary = end.summary.slice(0, SUMMARY_MAX_CHARS);
  const at = end.at ?? new Date();
  const completedAt = at.toISOString();
  const quiet = status === 'completed' && !hasFindings;
  const ended = await automationRepo.transitionRun(run.id, status, {
    hasFindings: hasFindings ? 1 : 0,
    summary,
    completedAt,
    interruptedAt: end.failure === 'interrupted' ? completedAt : null,
    failureCause: end.failure,
    ...(quiet ? { triageStatus: 'reviewed' } : null),
  });
  if (!ended) return false;
  if (hasFindings && !end.decided) await markFindingsHandled(automation.id, run.id, completedAt);
  if (status === 'failed' && run.threadId !== null && !end.shownByThread) {
    await postFailure(automation.userId, run.threadId, { message: summary }, completedAt);
  }
  relayToUser(automation.userId, {
    type: 'automation:run_completed',
    threadId: run.threadId ?? '',
    data: {
      automationId: automation.id,
      runId: run.id,
      status,
      hasFindings,
      summary,
      failure: end.failure ?? undefined,
    },
  });
  if (!quiet && automation.userId) {
    void Promise.all([
      import('./pulse/index.js'),
      automationRepo.getAutomation(automation.id),
    ]).then(([{ notifyPulseAutomationEvent }, fullAutomation]) => {
      if (!fullAutomation) return;
      notifyPulseAutomationEvent({
        userId: automation.userId,
        runId: run.id,
        projectId: fullAutomation.projectId,
        title: fullAutomation.name,
        status: status === 'failed' ? 'failed' : 'completed_unread',
        summary:
          summary || (status === 'failed' ? 'Automation run failed' : 'New findings reported'),
        meta: {
          automationId: automation.id,
          hasFindings,
          threadId: run.threadId ?? null,
        },
      });
    });
  }
  void clearRunWorkspace(run.id, at);
  return true;
}

/** Say in the run's thread, kept and live, why the run failed. */
async function postFailure(
  userId: string,
  threadId: string,
  data: AutomationFailedEventData,
  createdAt: string,
): Promise<void> {
  const id = crypto.randomUUID();
  const type = AUTOMATION_FAILED_EVENT;
  await saveThreadEvent(threadId, type, { ...data }, id);
  const event = { id, threadId, type, data: JSON.stringify(data), createdAt };
  relayToUser(userId, { type: 'thread:event', threadId, data: { event } });
}

/** A server has this long to open a run's issues, and an agent to answer again; then the sweep acts. */
const OPENING_MS = 30 * 60_000;

const INTERRUPTED_SUMMARY =
  'The runner stopped while the agent worked. Continue its thread to finish the run.';

const NO_SUMMARY = 'No summary available';

/** Whether an interrupted run can be resumed by a completed thread. */
function canResumeInterrupted(
  run: Pick<typeof schema.automationRuns.$inferSelect, 'status' | 'interruptedAt'>,
  status: string,
): boolean {
  return status === 'completed' && run.status === 'failed' && run.interruptedAt !== null;
}

/** Build the `endRun` arguments for a terminal thread status. */
async function terminalRunEnd(
  threadId: string,
  status: string,
  refusedReplyId: string | null,
  reply: Reply,
) {
  if (status === 'completed') {
    return { summary: reply?.content ?? NO_SUMMARY, failure: null, shownByThread: true };
  }
  const interrupted = status === 'interrupted';
  if (refusedReplyId !== null) {
    const summary = `No issue was opened: the agent's answer was not valid, and it ended ${status} when asked again.`;
    return { summary, failure: interrupted ? ('interrupted' as const) : ('answer' as const) };
  }
  if (interrupted) {
    return { summary: INTERRUPTED_SUMMARY, failure: 'interrupted' as const, shownByThread: true };
  }
  const unprepared = status === 'failed' ? await workspaceFailure(threadId) : null;
  if (unprepared !== null) {
    const summary = `Its workspace could not be prepared: ${unprepared}`;
    return { summary, failure: 'workspace' as const, shownByThread: true };
  }
  return { summary: reply?.content ?? NO_SUMMARY, failure: 'agent' as const, shownByThread: true };
}

/**
 * Complete the automation run attached to `threadId`, if any. Idempotent: only
 * a run still `running` is updated; any other thread is ignored. A run that
 * failed because its agent was interrupted is taken up again when the agent
 * completes after all: its owner continued the thread.
 */
export async function onAutomationThreadTerminal(
  threadId: string,
  status: string,
  issueDeps: AutomationIssuesDeps = liveIssueDeps,
): Promise<void> {
  const run = await automationRepo.getRunByThreadId(threadId);
  if (!run) return;
  const goesOn = canResumeInterrupted(run, status);
  if (run.status !== 'running' && !goesOn) return;
  const automation = await automationRepo.getAutomation(run.automationId);
  if (!automation) return;

  const reply = await lastAssistantReply(threadId);
  if (status === 'completed' && isRepeatedEnd(run, reply, issueDeps)) return;
  if (
    goesOn &&
    !(await automationRepo.transitionRun(run.id, 'running', {
      interruptedAt: null,
      failureCause: null,
      completedAt: null,
    }))
  ) {
    return;
  }

  if (status === 'completed' && automation.issuesConfig !== null && (await wasGivenFindings(run))) {
    // Only the process that takes it opens issues: a thread may end twice.
    const checkDeadlineAt = openingDeadline(issueDeps);
    if (!(await automationRepo.transitionRun(run.id, 'opening', { checkDeadlineAt }, run))) return;
    await openIssuesAndEnd(issueDeps, automation, { ...run, threadId }, reply);
    return;
  }

  const nextStatus = status === 'completed' ? 'completed' : 'failed';
  const ended = await endRun(automation, { id: run.id, threadId }, nextStatus, {
    ...(await terminalRunEnd(threadId, status, run.refusedReplyId, reply)),
    at: issueDeps.now?.(),
  });
  // Ended meanwhile (the stale sweep, or a second terminal event): that
  // outcome stands and its notification has already been sent.
  if (!ended) return;

  await archiveRunsBeyondHistory(automation.id, automation.maxRunHistory);
}

type Automation = typeof schema.automations.$inferSelect;
type Run = Pick<typeof schema.automationRuns.$inferSelect, 'id' | 'refusedReplyId'> & {
  threadId: string;
  /** Its owner asks for its issues again: a later run may have taken some of its findings. */
  retried?: boolean;
};
type Reply = { id: string; content: string } | null;

/**
 * Whether this end is the one whose answer was refused, told again: the agent
 * has not replied since. Past the deadline the request counts as lost.
 */
function isRepeatedEnd(
  run: typeof schema.automationRuns.$inferSelect,
  reply: Reply,
  { now }: AutomationIssuesDeps,
): boolean {
  return (
    run.refusedReplyId !== null &&
    run.refusedReplyId === (reply?.id ?? '') &&
    (run.checkDeadlineAt ?? '') >= (now?.() ?? new Date()).toISOString()
  );
}

const openingDeadline = ({ now }: AutomationIssuesDeps): string =>
  new Date((now?.() ?? new Date()).getTime() + OPENING_MS).toISOString();

/** Whether the run's agent had findings to propose issues for. */
async function wasGivenFindings(run: { id: string; automationId: string }): Promise<boolean> {
  return (await findingsOfRun(run.automationId, run.id)).length > 0;
}

/** Open the issues of a run this process took (`opening`), and end it. */
async function openIssuesAndEnd(
  deps: AutomationIssuesDeps,
  automation: Automation,
  run: Run,
  reply: Reply,
): Promise<void> {
  const outcome = await runIssues(deps, automation, run, reply).catch((error): RunIssuesOutcome => {
    log.error('Automation issues could not be opened', {
      namespace: 'automation',
      automationId: automation.id,
      runId: run.id,
      error: errorMessage(error),
    });
    return { status: 'failed', summary: 'Its issues could not be opened' };
  });
  const { status, invalidAnswer } = outcome;
  const failure =
    status === 'completed'
      ? null
      : (outcome.failure ?? (invalidAnswer === undefined ? 'issues' : 'answer'));
  let { summary } = outcome;
  if (invalidAnswer !== undefined && run.refusedReplyId === null) {
    const asked = await askAgain(deps, automation, run, reply, invalidAnswer);
    if (asked.isOk()) return;
    summary = `${summary} It could not be asked again: ${asked.error}.`;
  }
  const at = deps.now?.();
  if (await endRun(automation, run, status, { summary, failure, decided: true, at })) {
    await archiveRunsBeyondHistory(automation.id, automation.maxRunHistory);
  }
}

/**
 * Ask the run's agent, once, for an answer that can be read. The run goes back
 * to `running` before the request leaves, with the reply it refused: the end
 * of the thread that follows is handled like the first, whichever server sees it.
 */
async function askAgain(
  deps: AutomationIssuesDeps,
  { userId, projectId }: Automation,
  run: Run,
  reply: Reply,
  problem: string,
): Promise<Result<void, string>> {
  if (!(await deps.mayWork(userId, projectId))) {
    return err('its owner can no longer act in this project');
  }
  const asking = await automationRepo.transitionRun(run.id, 'running', {
    refusedReplyId: reply?.id ?? '',
    checkDeadlineAt: openingDeadline(deps),
  });
  // Another process moved the run on: what happens next is its decision.
  if (!asking) return ok(undefined);
  return deps
    .askAgent(userId, run.threadId, answerAgainPrompt(problem))
    .catch((error) => err(errorMessage(error)));
}

async function runIssues(
  deps: AutomationIssuesDeps,
  automation: Automation,
  run: Run,
  reply: Reply,
): Promise<RunIssuesOutcome> {
  const issues = storedIssues(automation.issuesConfig);
  if (issues.isErr()) {
    return {
      status: 'failed',
      summary: 'Its issue settings cannot be read: save them again',
      failure: 'settings',
    };
  }
  // Turned off after the agent answered.
  if (!issues.value) return { status: 'completed', summary: 'Its issues were turned off' };
  // Issues are opened as the owner, so the answer must come from their thread alone.
  if (await lineHasSteerShare(run.threadId)) {
    return {
      status: 'failed',
      summary: 'No issue was opened: its thread is shared with someone who can write in it',
    };
  }
  return openRunIssues(deps, automation, issues.value, run, reply?.content ?? null);
}

/**
 * Open the issues a failed run could not open, from the answer it already has:
 * only for its findings with no issue, not dismissed and not given to a later
 * run. False when the run is not one of those now. `finished` settles when it
 * ended again; if this server stops first, the sweep goes on with it.
 */
export async function retryRunIssues(
  automation: Automation,
  run: Omit<Run, 'retried'>,
  deps: AutomationIssuesDeps = liveIssueDeps,
): Promise<{ finished: Promise<void> } | null> {
  if (!(await automationRepo.retryOpening(run.id, openingDeadline(deps)))) return null;
  relayToUser(automation.userId, {
    type: 'automation:run_updated',
    threadId: run.threadId,
    data: { automationId: automation.id, runId: run.id, status: 'running' },
  });
  const reply = await lastAssistantReply(run.threadId);
  const retried = { ...run, refusedReplyId: run.refusedReplyId ?? '', retried: true };
  const finished = openIssuesAndEnd(deps, automation, retried, reply).catch((error) => {
    log.error('Automation issues could not be opened again', {
      namespace: 'automation',
      automationId: automation.id,
      runId: run.id,
      error: errorMessage(error),
    });
  });
  return { finished };
}

/** Finish the runs whose server stopped while it opened their issues. */
export async function resumeOpeningRuns(deps: AutomationIssuesDeps = liveIssueDeps): Promise<void> {
  const at = (deps.now?.() ?? new Date()).toISOString();
  for (const run of await automationRepo.lostOpeningRuns(at)) {
    const { id, threadId, checkDeadlineAt } = run;
    const automation = await automationRepo.getAutomation(run.automationId);
    if (!automation || threadId === null || checkDeadlineAt === null) continue;
    if (!(await automationRepo.takeOverOpening(id, checkDeadlineAt, openingDeadline(deps)))) {
      continue;
    }
    const reply = await lastAssistantReply(threadId);
    await openIssuesAndEnd(deps, automation, { ...run, threadId }, reply);
  }
}

/**
 * Settle the runs asked for their answer again whose thread ended without this
 * server hearing of it, or which were never asked because their server stopped.
 */
export async function endOverdueAnswers(deps: AutomationIssuesDeps = liveIssueDeps): Promise<void> {
  const at = (deps.now?.() ?? new Date()).toISOString();
  for (const threadId of await automationRepo.overdueAnswers(at)) {
    await completeRunIfThreadEnded(threadId, deps);
  }
}

const TERMINAL_THREAD_STATUSES = new Set(['completed', 'failed', 'stopped', 'interrupted']);

/**
 * Complete the run now if its thread already ended. The runner can persist
 * the thread's terminal status (a different stream from the launch's answer)
 * before the run row exists; that one terminal event then finds no run, so
 * the scheduler calls this right after it inserts the row.
 */
export async function completeRunIfThreadEnded(
  threadId: string,
  issueDeps?: AutomationIssuesDeps,
): Promise<void> {
  const thread = await dbGet<{ status: string }>(
    db
      .select({ status: schema.threads.status })
      .from(schema.threads)
      .where(eq(schema.threads.id, threadId)),
  );
  if (thread && TERMINAL_THREAD_STATUSES.has(thread.status)) {
    await onAutomationThreadTerminal(threadId, thread.status, issueDeps);
  }
}

async function lastAssistantReply(threadId: string): Promise<Reply> {
  const row = await dbGet<{ id: string; content: string }>(
    db
      .select({ id: schema.messages.id, content: schema.messages.content })
      .from(schema.messages)
      .where(and(eq(schema.messages.threadId, threadId), eq(schema.messages.role, 'assistant')))
      .orderBy(desc(schema.messages.timestamp))
      .limit(1),
  );
  return row?.content ? row : null;
}

/** Archive the threads of finished runs older than the newest `maxRunHistory`. */
async function archiveRunsBeyondHistory(automationId: string, maxRunHistory: number) {
  const finished = await dbAll<{ threadId: string | null }>(
    db
      .select({ threadId: schema.automationRuns.threadId })
      .from(schema.automationRuns)
      .where(
        and(
          eq(schema.automationRuns.automationId, automationId),
          isNotNull(schema.automationRuns.threadId),
          notInArray(schema.automationRuns.status, [...OPEN_AUTOMATION_RUN_STATES]),
        ),
      )
      .orderBy(desc(schema.automationRuns.startedAt)),
  );
  const old = finished.slice(Math.max(0, maxRunHistory)).flatMap((r) => r.threadId ?? []);
  if (old.length === 0) return;
  await dbRun(
    db
      .update(schema.threads)
      .set({ archived: 1, updatedAt: new Date().toISOString() })
      .where(and(inArray(schema.threads.id, old), eq(schema.threads.archived, 0))),
  );
  log.info('Archived automation runs beyond history limit', {
    namespace: 'automation',
    automationId,
    count: old.length,
  });
}
