/**
 * Server-owned automation scheduler.
 *
 * Holds one cron job per enabled automation and, on each occurrence (or a
 * manual trigger), starts a read-only thread on the automation OWNER's runner
 * through `startThreadOnRunner` — the same path interactive threads take, so
 * runner isolation and the project ↔ runner binding apply unchanged. Runs are
 * recorded in `automation_runs` and completed by `onAutomationThreadTerminal`
 * when the runner persists the thread's terminal status.
 *
 * Every server process that calls `startAutomationScheduler` holds a timer for
 * every automation, and each scheduled occurrence is taken with a
 * compare-and-set on `next_run_at` before its run starts (`fire`), and then
 * recorded in `automation_occurrence_claims` (see `takeOccurrence` for why the
 * compare-and-set alone is not enough), so several processes start one run per
 * occurrence. The stale-run sweep and manual runs
 * need no such claim: both are already compare-and-sets or deliberate.
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import { errorMessage } from '@funny/shared/errors';
import { AUTOMATION_DISALLOWED_TOOLS, automationRunsReadOnly } from '@funny/shared/models';
import { Cron } from 'croner';
import { and, asc, eq, gte, lt } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { err, ok, type Result } from 'neverthrow';

import { db, dbAll, dbRun } from '../db/index.js';
import * as schema from '../db/schema.js';
import { audit } from '../lib/audit.js';
import { log } from '../lib/logger.js';
import { serverActivities, type ServerActivities } from './activities/server-activities.js';
import * as automationRepo from './automation-repository.js';
import { completeRunIfThreadEnded } from './automation-runs.js';
import { relayToUser } from './browser-events.js';
import {
  startThreadOnRunner,
  type RunnerPorts,
  type StartThreadError,
} from './runner-thread-launcher.js';
import { occurrenceTaken, scheduleProblem } from './schedules.js';
import { mayStartWork } from './work-access.js';

type Automation = typeof schema.automations.$inferSelect;

/** A scheduled job — croner in production, a fake in tests. */
export interface AutomationJob {
  stop(): void;
  nextRun(): Date | null;
}

/** `onTick` settles when the run is recorded, and never rejects. */
export type CreateJob = (pattern: string, onTick: () => Promise<void>) => AutomationJob;

/** A repeating stale-run sweep — an interval in production, a fake in tests. */
export interface SweepTimer {
  stop(): void;
}

/** `onSweep` never rejects. */
export type StartSweep = (onSweep: () => Promise<void>) => SweepTimer;

export interface AutomationSchedulerDeps {
  ports: RunnerPorts;
  createJob?: CreateJob;
  startSweep?: StartSweep;
  /** Launcher override for tests. */
  launch?: typeof startThreadOnRunner;
  now?: () => Date;
  /** Records skips and unscheduled automations (default: the server's activities). */
  activities?: Pick<ServerActivities, 'recordServerActivity'>;
  /** Whether the owner may still start work in the project (default: `mayStartWork`). */
  checkAccess?: (userId: string, projectId: string) => Promise<boolean>;
}

/** A run still `running` after this long gets marked failed (startup and every sweep). */
export const STALE_RUN_MS = 24 * 60 * 60 * 1000;

/** How often the stale-run sweep runs while the server is up. */
const STALE_RUN_SWEEP_MS = 60 * 60 * 1000;

/**
 * The production sweep. A run whose runner died never reports a terminal
 * status, so without it the run would stay `running` until the next restart
 * (#198). `unref` keeps the timer from holding the process open.
 */
const startIntervalSweep: StartSweep = (onSweep) => {
  const timer = setInterval(() => void onSweep(), STALE_RUN_SWEEP_MS);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
};

/**
 * The production job. Croner awaits the tick's promise, and `protect` skips an
 * occurrence while the previous one is still pending, so a slow dispatch is
 * never overlapped by the next. (The agent run itself finishes later, in
 * `automation-runs.ts`.)
 */
export const createCronJob: CreateJob = (pattern, onTick) =>
  new Cron(pattern, { protect: true }, onTick);

/**
 * Why `pattern` is not a schedule croner can run, or null when it is. The same
 * parser as `createCronJob`, so a schedule accepted on save is one the
 * scheduler can run (track-user-and-scheduled-actions, design D1).
 */
export const parseAutomationSchedule = scheduleProblem;

const jobs = new Map<string, AutomationJob>();
/** The run each automation's current skip streak was recorded for (design D2). */
const skipRecordedFor = new Map<string, string>();
let deps: AutomationSchedulerDeps | null = null;
let sweep: SweepTimer | null = null;

const now = () => (deps?.now ?? (() => new Date()))();

// ── Lifecycle ────────────────────────────────────────────────────

export async function startAutomationScheduler(d: AutomationSchedulerDeps): Promise<void> {
  stopAutomationScheduler();
  deps = d;
  await failStaleRuns();
  sweep = (d.startSweep ?? startIntervalSweep)(sweepStaleRuns);
  const enabled = (await automationRepo.listAutomations()).filter((a) => a.enabled);
  for (const automation of enabled) await schedule(automation);
  log.info('Automation scheduler started', { namespace: 'automation', jobs: jobs.size });
}

export function stopAutomationScheduler(): void {
  for (const job of jobs.values()) job.stop();
  jobs.clear();
  skipRecordedFor.clear();
  sweep?.stop();
  sweep = null;
  deps = null;
}

/**
 * Reschedules of one automation, chained: two in flight would each unschedule,
 * read and schedule, and the first job would be overwritten without a stop.
 */
const reschedules = new Map<string, Promise<void>>();

/** Re-read an automation and (re)schedule it — call after create/update. */
export function rescheduleAutomation(id: string): Promise<void> {
  const previous = reschedules.get(id) ?? Promise.resolve();
  const next = previous.then(() => rescheduleNow(id));
  const settled = next.catch(() => undefined);
  reschedules.set(id, settled);
  void settled.then(() => {
    if (reschedules.get(id) === settled) reschedules.delete(id);
  });
  return next;
}

async function rescheduleNow(id: string): Promise<void> {
  unscheduleAutomation(id);
  const automation = await automationRepo.getAutomation(id);
  if (!automation) return;
  if (automation.enabled && deps) {
    await schedule(automation);
  } else if (automation.nextRunAt) {
    await automationRepo.updateAutomationRow(id, { nextRunAt: null });
  }
}

/** Stop firing an automation — call after delete. */
export function unscheduleAutomation(id: string): void {
  jobs.get(id)?.stop();
  jobs.delete(id);
}

/** Number of scheduled jobs (diagnostics / tests). */
export function scheduledAutomationCount(): number {
  return jobs.size;
}

async function schedule(automation: Automation): Promise<void> {
  if (!deps) return;
  let job: AutomationJob;
  try {
    job = (deps.createJob ?? createCronJob)(automation.schedule, () => tick(automation.id));
  } catch (e) {
    const reason = errorMessage(e);
    log.warn('Invalid automation schedule — not scheduled', {
      namespace: 'automation',
      automationId: automation.id,
      schedule: automation.schedule,
      error: reason,
    });
    // The owner is told the automation will not run (saved before schedules
    // were validated on save).
    await activities().recordServerActivity(
      {
        kind: 'automation.unscheduled',
        userId: automation.userId,
        projectId: automation.projectId,
        title: `Automation "${automation.name}" is not scheduled`,
        input: { automationId: automation.id, schedule: automation.schedule },
        origin: 'system',
      },
      { ok: false, error: `Its schedule "${automation.schedule}" cannot be read: ${reason}` },
    );
    return;
  }
  // A job set meanwhile (a reschedule racing a start) is stopped, never leaked.
  jobs.get(automation.id)?.stop();
  jobs.set(automation.id, job);
  await recordNextRun(automation.id);
}

async function recordNextRun(id: string): Promise<void> {
  const next = jobs.get(id)?.nextRun();
  await automationRepo.updateAutomationRow(id, { nextRunAt: next ? next.toISOString() : null });
}

/**
 * One occurrence. Returning the promise is what lets croner's `protect` skip
 * the next occurrence while this one runs; a failure is logged here because
 * croner does not catch what the tick rejects with (#185).
 */
function tick(id: string): Promise<void> {
  return logFailure(fire(id), 'Automation tick failed', { automationId: id });
}

/** Settle `work`, logging a rejection instead of passing it on to a timer. */
function logFailure(
  work: Promise<void>,
  message: string,
  fields: { automationId?: string } = {},
): Promise<void> {
  return work.catch((cause: unknown) => {
    log.error(message, {
      namespace: 'automation',
      ...fields,
      error: errorMessage(cause),
    });
  });
}

async function fire(id: string): Promise<void> {
  // Re-read so an edit that raced the tick (prompt, model, disable) is honored.
  const automation = await automationRepo.getAutomation(id);
  if (!automation?.enabled) return;
  // One run per occurrence across server processes: only the process that
  // moves `next_run_at` to the following occurrence goes on.
  if (!(await takeOccurrence(id, automation.nextRunAt ?? null))) return;
  const running = await runInProgress(id);
  if (running) {
    log.info('Automation tick skipped: the previous run is still running', {
      namespace: 'automation',
      automationId: id,
    });
    await recordSkip(automation, running);
  } else {
    skipRecordedFor.delete(id);
    await runAutomation(automation);
  }
}

/**
 * Take the occurrence this process just reached. False when a peer already
 * took it: the stored next run time is already the following occurrence (or a
 * later one), the compare-and-set from the stored value changed nothing, or a
 * peer already recorded the occurrence's claim. Compares stored times only,
 * never a clock, so the processes' clocks may differ.
 *
 * The compare-and-set alone is not enough: scheduling (`recordNextRun`) writes
 * `next_run_at` without a condition, so a process that schedules the
 * automation just before an occurrence can move it back after a peer took the
 * occurrence, and then take it again from that value. The claim row is keyed
 * by the stored time and `next` together, which every process reaching this
 * occurrence reads and computes the same. `next` alone is not enough: after an
 * edit of the schedule, a later occurrence can have the same following one
 * (an hourly run at 12:00 and, once made half-hourly, the one at 12:30 are
 * both followed by 13:00), and its claim would collide with the earlier one.
 */
async function takeOccurrence(id: string, stored: string | null): Promise<boolean> {
  const next = jobs.get(id)?.nextRun()?.toISOString() ?? null;
  const taken =
    occurrenceTaken(stored, next) ||
    !(await automationRepo.claimOccurrence(id, stored, next)) ||
    (next !== null &&
      !(await automationRepo.recordOccurrenceClaim(
        id,
        occurrenceClaimKey(stored, next),
        now().toISOString(),
      )));
  if (taken) {
    log.debug('Automation occurrence already taken by another server process', {
      namespace: 'automation',
      automationId: id,
    });
  }
  return !taken;
}

/** The claim key of the occurrence taken from `stored` to `next`. */
function occurrenceClaimKey(stored: string | null, next: string): string {
  return `${stored ?? ''}>${next}`;
}

/**
 * Whether a scheduled tick would overlap the previous run: one still
 * `running` (its thread has not reported a terminal status). A run older than
 * `STALE_RUN_MS` does not count, so one lost completion cannot stop the
 * automation for good; the stale-run sweep marks those failed. Manual runs skip this.
 */
async function runInProgress(
  automationId: string,
): Promise<{ id: string; startedAt: string } | null> {
  const since = new Date(now().getTime() - STALE_RUN_MS).toISOString();
  const active = await dbAll<{ id: string; startedAt: string }>(
    db
      .select({ id: schema.automationRuns.id, startedAt: schema.automationRuns.startedAt })
      .from(schema.automationRuns)
      .where(
        and(
          eq(schema.automationRuns.automationId, automationId),
          eq(schema.automationRuns.status, 'running'),
          gte(schema.automationRuns.startedAt, since),
        ),
      )
      .limit(1),
  );
  return active[0] ?? null;
}

function activities(): Pick<ServerActivities, 'recordServerActivity'> {
  return deps?.activities ?? serverActivities;
}

/** The first skip while a run is still running is recorded; the rest of the streak is not. */
async function recordSkip(
  automation: Automation,
  running: { id: string; startedAt: string },
): Promise<void> {
  if (skipRecordedFor.get(automation.id) === running.id) return;
  skipRecordedFor.set(automation.id, running.id);
  await activities().recordServerActivity(
    {
      kind: 'automation.skipped',
      userId: automation.userId,
      projectId: automation.projectId,
      title: `Skipped a run of "${automation.name}": the previous one is still running`,
      input: { automationId: automation.id, runningSince: running.startedAt },
      origin: 'system',
    },
    { ok: true },
  );
}

// ── Dispatch ─────────────────────────────────────────────────────

export interface StartedRun {
  runId: string;
  threadId: string;
}

/** The owner lost the project or the account: nothing runs for them until they turn it on again. */
async function turnOff(automation: Automation): Promise<StartThreadError> {
  const message = 'Its owner can no longer start threads in this project';
  await automationRepo.updateAutomationRow(automation.id, { enabled: 0, nextRunAt: null });
  unscheduleAutomation(automation.id);
  audit({
    action: 'automation.disabled_access_lost',
    actorId: automation.userId,
    detail: message,
    meta: { automationId: automation.id, projectId: automation.projectId },
  });
  await activities().recordServerActivity(
    {
      kind: 'automation.unscheduled',
      userId: automation.userId,
      projectId: automation.projectId,
      title: `Automation "${automation.name}" was turned off`,
      input: { automationId: automation.id, schedule: automation.schedule },
      origin: 'system',
    },
    { ok: false, error: message },
  );
  return { kind: 'access-lost', status: 403, message };
}

/**
 * Start one run now (scheduled tick or manual trigger). A dispatch failure is
 * still recorded as a failed run so it shows in the owner's history.
 */
export async function runAutomation(
  automation: Automation,
): Promise<Result<StartedRun, StartThreadError>> {
  if (!deps) {
    return err({ kind: 'runner-unavailable', status: 502, message: 'Scheduler not started' });
  }
  if (!(await (deps.checkAccess ?? mayStartWork)(automation.userId, automation.projectId))) {
    return err(await turnOff(automation));
  }
  const runId = nanoid();
  const startedAt = now().toISOString();
  const title = `[Auto] ${automation.name} - ${now().toLocaleDateString()}`;

  const launched = await (deps.launch ?? startThreadOnRunner)(
    {
      userId: automation.userId,
      body: {
        projectId: automation.projectId,
        title,
        mode: 'local',
        source: 'automation',
        provider: automation.provider,
        model: automation.model,
        // Absent (dropped from the JSON): the run uses the model's default effort.
        effort: automation.effort ?? undefined,
        permissionMode: automation.permissionMode,
        prompt: automation.prompt,
        disallowedTools: [...AUTOMATION_DISALLOWED_TOOLS],
        // Codex applies no tool list: its read-only profile holds the run.
        ...(automationRunsReadOnly(automation.provider) ? { readOnly: true } : null),
      },
    },
    deps.ports,
  );

  const threadId = launched.isOk() ? launched.value.threadId : undefined;
  if (launched.isErr() || !threadId) {
    const error: StartThreadError = launched.isErr()
      ? launched.error
      : { kind: 'runner-error', status: 502, message: 'Runner returned no thread id' };
    await recordFailedDispatch(automation, runId, title, startedAt, error.message);
    log.warn('Automation run could not start', {
      namespace: 'automation',
      automationId: automation.id,
      runId,
      reason: error.message,
    });
    return err(error);
  }

  await automationRepo.createRun({
    id: runId,
    automationId: automation.id,
    threadId,
    status: 'running',
    triageStatus: 'pending',
    startedAt,
  });
  await automationRepo.updateAutomationRow(automation.id, { lastRunAt: startedAt });
  relayToUser(automation.userId, {
    type: 'automation:run_started',
    threadId,
    data: { automationId: automation.id, runId },
  });
  log.info('Automation run started', {
    namespace: 'automation',
    automationId: automation.id,
    runId,
    threadId,
  });
  // The run started; a failure to reconcile it is logged, never the launch's.
  await completeRunIfThreadEnded(threadId).catch((error) =>
    log.error('Could not check whether the automation run already ended', {
      namespace: 'automation',
      automationId: automation.id,
      runId,
      threadId,
      error: errorMessage(error),
    }),
  );
  return ok({ runId, threadId });
}

/**
 * `automation_runs.thread_id` is a required FK, so a run that never reached a
 * runner is recorded against an archived placeholder thread that carries the
 * failure. It shows in the run history and inbox like any failed run.
 */
async function recordFailedDispatch(
  automation: Automation,
  runId: string,
  title: string,
  startedAt: string,
  reason: string,
): Promise<void> {
  const threadId = nanoid();
  await dbRun(
    db.insert(schema.threads).values({
      id: threadId,
      projectId: automation.projectId,
      userId: automation.userId,
      title,
      mode: 'local',
      status: 'failed',
      source: 'automation',
      archived: 1,
      completedAt: startedAt,
      createdAt: startedAt,
      updatedAt: startedAt,
    }),
  );
  const summary = `Run could not start: ${reason}`;
  await automationRepo.createRun({
    id: runId,
    automationId: automation.id,
    threadId,
    status: 'failed',
    triageStatus: 'pending',
    startedAt,
  });
  await automationRepo.updateRun(runId, { hasFindings: 0, summary, completedAt: startedAt });
  await automationRepo.updateAutomationRow(automation.id, { lastRunAt: startedAt });
  relayToUser(automation.userId, {
    type: 'automation:run_completed',
    threadId,
    data: { automationId: automation.id, runId, hasFindings: false, summary },
  });
}

/** One periodic sweep. A failure is logged, never thrown into the timer. */
function sweepStaleRuns(): Promise<void> {
  return logFailure(
    failStaleRuns().then(pruneOccurrenceClaims),
    'Stale automation run sweep failed',
  );
}

/**
 * Occurrence claims are kept this long. A claim only has to outlive the moment
 * its peers reach the same occurrence, seconds apart; a week also covers
 * clocks that differ by far more than a server's ever should.
 */
export const OCCURRENCE_CLAIM_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function pruneOccurrenceClaims(): Promise<void> {
  const cutoff = new Date(now().getTime() - OCCURRENCE_CLAIM_RETENTION_MS).toISOString();
  return automationRepo.pruneOccurrenceClaims(cutoff);
}

const STALE_RUN_SUMMARY = 'No completion was reported for this run';

/** Runs whose thread never reported a terminal status don't stay `running` forever. */
async function failStaleRuns(): Promise<void> {
  const cutoff = new Date(now().getTime() - STALE_RUN_MS).toISOString();
  const stale = await dbAll<{ id: string; threadId: string; automationId: string; userId: string }>(
    db
      .select({
        id: schema.automationRuns.id,
        threadId: schema.automationRuns.threadId,
        automationId: schema.automationRuns.automationId,
        userId: schema.automations.userId,
      })
      .from(schema.automationRuns)
      .innerJoin(schema.automations, eq(schema.automations.id, schema.automationRuns.automationId))
      .where(
        and(
          eq(schema.automationRuns.status, 'running'),
          lt(schema.automationRuns.startedAt, cutoff),
        ),
      )
      .orderBy(asc(schema.automationRuns.startedAt)),
  );
  let failed = 0;
  for (const run of stale) {
    // Only a run still `running`: a completion that landed after the select wins.
    const updated = await db
      .update(schema.automationRuns)
      .set({
        status: 'failed',
        hasFindings: 0,
        summary: STALE_RUN_SUMMARY,
        completedAt: now().toISOString(),
      })
      .where(and(eq(schema.automationRuns.id, run.id), eq(schema.automationRuns.status, 'running')))
      .returning({ id: schema.automationRuns.id });
    if (updated.length === 0) continue;
    failed++;
    // The sweep also runs while browsers are open, so tell the owner's.
    relayToUser(run.userId, {
      type: 'automation:run_completed',
      threadId: run.threadId,
      data: {
        automationId: run.automationId,
        runId: run.id,
        hasFindings: false,
        summary: STALE_RUN_SUMMARY,
      },
    });
  }
  if (failed) {
    log.warn('Marked stale automation runs as failed', { namespace: 'automation', count: failed });
  }
}
