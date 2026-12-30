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
 * occurrence. An edit reschedules in the process that handled it only: a tick
 * whose job was made from another pattern than the stored one starts nothing and
 * replaces the job (`replaceStaleJob`). The stale-run sweep and manual runs
 * need no such claim: both are already compare-and-sets or deliberate.
 *
 * @domain subdomain: Automation
 * @domain type: app-service
 * @domain layer: application
 */

import type { AutomationCheck } from '@funny/shared/contracts/automations';
import { errorMessage } from '@funny/shared/errors';
import { AUTOMATION_DISALLOWED_TOOLS, automationRunsReadOnly } from '@funny/shared/models';
import { Cron } from 'croner';
import { and, asc, eq, gte, inArray, lt, or } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import { err, ok, type Result } from 'neverthrow';

import { db, dbAll } from '../db/index.js';
import * as schema from '../db/schema.js';
import { audit } from '../lib/audit.js';
import { log } from '../lib/logger.js';
import { serverActivities, type ServerActivities } from './activities/server-activities.js';
import { type CheckedAgentStart, startCheckedRun, startFailure } from './automation-check-run.js';
import { storedCheck } from './automation-checks-stored.js';
import { liveIssueDeps } from './automation-issues-live.js';
import type { AutomationIssuesDeps } from './automation-issues.js';
import { closeFinishedPermanentIssues } from './automation-permanent-close.js';
import * as automationRepo from './automation-repository.js';
import { setRunRunnerPorts } from './automation-runner-ports.js';
import {
  completeRunIfThreadEnded,
  endOverdueAnswers,
  endRun,
  resumeOpeningRuns,
} from './automation-runs.js';
import { sandboxRefusal } from './automation-sandbox.js';
import { clearEndedWorkspaces } from './automation-workspace.js';
import { relayToUser } from './browser-events.js';
import { READ_ONLY_SHELL_RULE } from './factory/role-runner/index.js';
import { awaitsApproval, skillConfig, type StoredSkill } from './repo-automations/definition.js';
import {
  startThreadOnRunner,
  type RunnerPorts,
  type StartThreadError,
} from './runner-thread-launcher.js';
import { occurrenceTaken } from './schedules.js';
import { postThreadFollowUp } from './thread-follow-ups.js';
import { sandboxWaker } from './thread-sandboxes/sandbox-lifecycle.js';
import { sandboxServerLauncher } from './thread-sandboxes/sandbox-server-launch.js';
import { onSandboxThreadFailed } from './thread-sandboxes/sandbox-thread-failures.js';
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
  /** The same for a run in a sandbox (default: the owner's sandbox for the project). */
  launchSandbox?: ReturnType<typeof sandboxServerLauncher>;
  now?: () => Date;
  /** Records skips and unscheduled automations (default: the server's activities). */
  activities?: Pick<ServerActivities, 'recordServerActivity'>;
  /** Whether the owner may still start work in the project (default: `mayStartWork`). */
  checkAccess?: (userId: string, projectId: string) => Promise<boolean>;
  /** What opening issues uses (default: the live host). */
  issues?: AutomationIssuesDeps;
  /** How often a running check is read. */
  checkPollMs?: number;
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

/** A job of this process and the cron pattern it was made from. */
interface ScheduledJob {
  pattern: string;
  job: AutomationJob;
}

const jobs = new Map<string, ScheduledJob>();
/** The run each automation's current skip streak was recorded for (design D2). */
const skipRecordedFor = new Map<string, string>();
let deps: AutomationSchedulerDeps | null = null;
let sweep: SweepTimer | null = null;
/** Aborted when the scheduler stops: nobody waits for a check any more. */
let stopping = new AbortController();

const now = () => (deps?.now ?? (() => new Date()))();

// ── Lifecycle ────────────────────────────────────────────────────

export async function startAutomationScheduler(d: AutomationSchedulerDeps): Promise<void> {
  stopAutomationScheduler();
  deps = d;
  setRunRunnerPorts(d.ports);
  onSandboxThreadFailed((threadId) => completeRunIfThreadEnded(threadId, d.issues));
  await failStaleRuns();
  sweep = (d.startSweep ?? startIntervalSweep)(sweepStaleRuns);
  const enabled = (await automationRepo.listAutomations()).filter((a) => a.enabled);
  for (const automation of enabled) await schedule(automation);
  log.info('Automation scheduler started', { namespace: 'automation', jobs: jobs.size });
}

export function stopAutomationScheduler(): void {
  for (const { job } of jobs.values()) job.stop();
  jobs.clear();
  skipRecordedFor.clear();
  sweep?.stop();
  sweep = null;
  deps = null;
  onSandboxThreadFailed(null);
  stopping.abort();
  stopping = new AbortController();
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
  jobs.get(id)?.job.stop();
  jobs.delete(id);
}

/** What opening issues uses, as the scheduler was given it. */
export const automationIssueDeps = (): AutomationIssuesDeps => deps?.issues ?? liveIssueDeps;

/** The runners as the scheduler reaches them; null before it starts. */
export function automationRunnerPorts(): RunnerPorts | null {
  return deps?.ports ?? null;
}

/** Number of scheduled jobs (diagnostics / tests). */
export function scheduledAutomationCount(): number {
  return jobs.size;
}

async function schedule(automation: Automation): Promise<void> {
  if (await installJob(automation)) await recordNextRun(automation.id);
}

/**
 * Make the automation's job in this process, in place of the one it has, and
 * leave `next_run_at` alone. False when there is none: its schedule cannot be
 * read, or the scheduler is stopped.
 */
async function installJob(automation: Automation): Promise<boolean> {
  if (!deps) return false;
  let scheduled: ScheduledJob;
  try {
    const pattern = automation.schedule;
    const onTick = () => tick(automation.id, scheduled);
    scheduled = { pattern, job: (deps.createJob ?? createCronJob)(pattern, onTick) };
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
    return false;
  }
  // A job set meanwhile (a reschedule racing a start) is stopped, never leaked.
  unscheduleAutomation(automation.id);
  jobs.set(automation.id, scheduled);
  return true;
}

async function recordNextRun(id: string): Promise<void> {
  const next = jobs.get(id)?.job.nextRun();
  await automationRepo.updateAutomationRow(id, { nextRunAt: next ? next.toISOString() : null });
}

/**
 * One occurrence. Returning the promise is what lets croner's `protect` skip
 * the next occurrence while this one runs; a failure is logged here because
 * croner does not catch what the tick rejects with (#185).
 */
function tick(id: string, scheduled: ScheduledJob): Promise<void> {
  return logFailure(fire(id, scheduled), 'Automation tick failed', { automationId: id });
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

/**
 * The job that ticked no longer follows the stored automation: another server
 * process edited, disabled or deleted it (#680). Drop the job and, when the
 * automation is still enabled, make one with the stored schedule.
 *
 * It never writes `next_run_at`. The process that handled the edit did, and the
 * new job's next run is after this moment: writing it would pass over an
 * occurrence of the new pattern due right now, which a peer is about to take.
 *
 * Nothing is awaited between the check and the swap, so a reschedule in this
 * process either already took the ticking job out (its own job stays) or runs
 * later and replaces the one made here.
 */
async function replaceStaleJob(
  id: string,
  ticked: ScheduledJob,
  automation: Automation | undefined,
): Promise<void> {
  if (jobs.get(id) !== ticked) return;
  unscheduleAutomation(id);
  log.info('Automation tick ignored: its job no longer follows the stored automation', {
    namespace: 'automation',
    automationId: id,
    pattern: ticked.pattern,
    schedule: automation?.schedule,
    enabled: !!automation?.enabled,
  });
  if (automation?.enabled) await installJob(automation);
}

async function fire(id: string, scheduled: ScheduledJob): Promise<void> {
  // Re-read so an edit that raced the tick (prompt, model, disable) is honored.
  const automation = await automationRepo.getAutomation(id);
  if (!automation?.enabled || automation.schedule !== scheduled.pattern) {
    return replaceStaleJob(id, scheduled, automation);
  }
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
    const run = await runAutomation(automation);
    // The occurrence lasts as long as its check, for croner's `protect`.
    if (run.isOk()) await run.value.finished;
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
  const next = jobs.get(id)?.job.nextRun()?.toISOString() ?? null;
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

export interface RunInProgress {
  id: string;
  threadId: string | null;
  status: string;
  startedAt: string;
}

/**
 * Whether a scheduled tick would overlap the previous run: one whose check
 * runs and is in time, or one still `running` or `opening` its issues (its thread has not reported a
 * terminal status). A run older than
 * `STALE_RUN_MS` does not count, so one lost completion cannot stop the
 * automation for good; the stale-run sweep marks those failed. Manual runs skip
 * this, unless the automation has a check.
 */
export async function runInProgress(automationId: string): Promise<RunInProgress | null> {
  const since = new Date(now().getTime() - STALE_RUN_MS).toISOString();
  const active = await dbAll<RunInProgress>(
    db
      .select({
        id: schema.automationRuns.id,
        threadId: schema.automationRuns.threadId,
        status: schema.automationRuns.status,
        startedAt: schema.automationRuns.startedAt,
      })
      .from(schema.automationRuns)
      .where(
        and(
          eq(schema.automationRuns.automationId, automationId),
          or(
            and(
              inArray(schema.automationRuns.status, ['running', 'opening']),
              gte(schema.automationRuns.startedAt, since),
            ),
            // `opening`: a run of any day whose issues its owner asked for again.
            and(
              inArray(schema.automationRuns.status, ['checking', 'opening']),
              gte(schema.automationRuns.checkDeadlineAt, now().toISOString()),
            ),
          ),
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
  /** Absent when the run starts with a check: its thread may go with it. */
  threadId?: string;
  /** With a check: settles when it ended, and never rejects. */
  finished?: Promise<void>;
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
 * The agent's start with the skill of its automation, as files beside the
 * findings: from the version the run follows, never from the member's
 * checkout, which may have another (openspec repo-automations, D13).
 */
function withSkill(
  automation: Automation,
  skill: StoredSkill | null,
  { prompt = automation.prompt, roleInputs }: Partial<CheckedAgentStart> = {},
): Partial<CheckedAgentStart> & { prompt: string } {
  if (!skill) return { prompt, roleInputs };
  const others = Object.keys(skill.files).filter((name) => name !== 'skill.md');
  const beside =
    others.length > 0 ? ` It refers to files that are there too: ${others.join(', ')}.` : '';
  const instruction = `Follow the skill ${skill.path} of this repository. Read it before anything else: run \`cat "$FUNNY_ROLE_INPUTS/skill.md"\`.${beside} Use this copy, not one you find in the checkout. Its scripts are not run here.`;
  return {
    prompt: [prompt, instruction, ...(roleInputs ? [] : [READ_ONLY_SHELL_RULE])].join('\n\n'),
    roleInputs: { ...roleInputs, ...skill.files },
  };
}

/** Why an automation of the repository does not run now, or null (D11). */
function notApproved(automation: Automation): StartThreadError | null {
  if (automation.source !== 'repo') return null;
  const refused = (message: string): StartThreadError => ({
    kind: 'not-approved',
    status: 409,
    message,
  });
  if (automation.enabled !== 1) return refused('It is off: turn it on first');
  return awaitsApproval(automation)
    ? refused('Its check or its place changed in the repository: approve it first')
    : null;
}

/** What the creation of a run's thread says in either place. */
function runThreadBody(
  automation: Automation,
  { prompt, roleInputs }: Partial<CheckedAgentStart> & { prompt: string },
  held: boolean,
) {
  const sandboxed = automation.runsIn === 'sandbox';
  // Its shell is the read-only sandbox, so it is not denied.
  const readOnlyShell = sandboxed || held || !!roleInputs;
  return {
    projectId: automation.projectId,
    title: `[Auto] ${automation.name} - ${now().toLocaleDateString()}`,
    ...(held ? { holdAgent: true } : null),
    source: 'automation' as const,
    provider: automation.provider,
    model: automation.model,
    // Absent (dropped from the JSON): the run uses the model's default effort.
    effort: automation.effort ?? undefined,
    permissionMode: automation.permissionMode,
    // Without a check or a skill, nothing else told it how its shell behaves.
    prompt: sandboxed && !held && !roleInputs ? `${prompt}\n\n${READ_ONLY_SHELL_RULE}` : prompt,
    disallowedTools: AUTOMATION_DISALLOWED_TOOLS.filter(
      (tool) => !readOnlyShell || tool !== 'Bash',
    ),
    // Codex applies no tool list: its read-only profile holds the run.
    ...(readOnlyShell || automationRunsReadOnly(automation.provider) ? { readOnly: true } : null),
    ...(roleInputs ? { roleInputs } : null),
  };
}

/**
 * Create the thread of a run, in the place its automation names (openspec
 * automation-workspace, D2): a new worktree of the remote's default branch on
 * the owner's runner, or a new sandbox of theirs, which starts from that branch
 * too. A place that is not available fails the run: it never moves to the other.
 * `held`: its agent waits for a first message, which brings the findings of a
 * check as role inputs. A thread that gets role inputs, or that runs in a
 * sandbox, is read-only.
 */
async function createRunThread(
  host: AutomationSchedulerDeps,
  automation: Automation,
  start: Partial<CheckedAgentStart> & { prompt: string },
  held: boolean,
): Promise<Result<string, StartThreadError>> {
  const { userId } = automation;
  const refused = await sandboxRefusal(automation);
  if (refused) return err({ kind: 'runner-error', status: 409, message: refused });
  const body = runThreadBody(automation, start, held);
  const launched =
    automation.runsIn === 'sandbox'
      ? await (host.launchSandbox ?? sandboxServerLauncher(host.ports, { toUser: relayToUser }))(
          userId,
          body,
        )
      : await (host.launch ?? startThreadOnRunner)(
          { userId, body: { ...body, mode: 'worktree', fromDefaultBranch: true } },
          host.ports,
        );
  if (launched.isErr()) return err(launched.error);
  const { threadId } = launched.value;
  return threadId
    ? ok(threadId)
    : err({ kind: 'runner-error', status: 502, message: 'Runner returned no thread id' });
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
  const unapproved = notApproved(automation);
  if (unapproved) {
    log.info('Automation run refused: not approved', {
      namespace: 'automation',
      automationId: automation.id,
    });
    return err(unapproved);
  }
  const runId = nanoid();
  const startedAt = now().toISOString();
  const check = storedCheck(automation.checkConfig);
  if (check.isErr()) {
    const message = `its check cannot be read (${check.error}): save it again`;
    const error = { kind: 'runner-error', status: 500, message } as const;
    return err(await refuseRun(automation, runId, error, 'settings'));
  }
  const skill = skillConfig(automation.skillConfig);
  if (skill.isErr()) {
    const message = `its skill cannot be read (${skill.error})`;
    const error = { kind: 'runner-error', status: 500, message } as const;
    return err(await refuseRun(automation, runId, error, 'settings'));
  }
  if (check.value) return runChecked(automation, check.value, skill.value, runId);

  const launched = await createRunThread(
    deps,
    automation,
    withSkill(automation, skill.value),
    false,
  );
  if (launched.isErr()) return err(await refuseRun(automation, runId, launched.error));
  const threadId = launched.value;

  await automationRepo.createRun({
    id: runId,
    automationId: automation.id,
    threadId,
    status: 'running',
    triageStatus: 'pending',
    startedAt,
    ...automationRepo.versionOfRun(automation),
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

/** A run that begins with its check; the agent starts if it finds something new. */
async function runChecked(
  automation: Automation,
  check: AutomationCheck,
  skill: StoredSkill | null,
  runId: string,
): Promise<Result<StartedRun, StartThreadError>> {
  if (!deps) {
    return err({ kind: 'runner-unavailable', status: 502, message: 'Scheduler not started' });
  }
  // Two at once would give the same findings to two agents.
  if (await runInProgress(automation.id)) {
    const message = 'A run of this automation is still in progress';
    return err({ kind: 'already-running', status: 409, message });
  }
  const host = deps;
  const started = await startCheckedRun(
    {
      ports: host.ports,
      now,
      signal: stopping.signal,
      pollMs: host.checkPollMs,
      issues: host.issues ?? liveIssueDeps,
      prepare: () => createRunThread(host, automation, { prompt: automation.prompt }, true),
      startAgent: async (threadId, start) => {
        const { prompt: content, roleInputs } = withSkill(automation, skill, start);
        const effort = automation.effort ?? undefined;
        const sent = await postThreadFollowUp(
          host.ports,
          automation.userId,
          threadId,
          { content, roleInputs, effort },
          sandboxWaker(),
        );
        return sent.mapErr(({ message }) => message);
      },
    },
    automation,
    check,
    runId,
  );
  return started.map(({ finished }) => ({ runId, finished }));
}

/** Record a run that could not start, so it shows in the owner's history. */
async function refuseRun(
  automation: Automation,
  runId: string,
  error: StartThreadError,
  failure = startFailure(error),
): Promise<StartThreadError> {
  const at = now().toISOString();
  const summary = `Run could not start: ${error.message}`;
  await automationRepo.createRun({
    id: runId,
    automationId: automation.id,
    threadId: null,
    status: 'failed',
    triageStatus: 'pending',
    startedAt: at,
    ...automationRepo.versionOfRun(automation),
    hasFindings: 0,
    summary,
    failureCause: failure,
    completedAt: at,
  });
  await automationRepo.updateAutomationRow(automation.id, { lastRunAt: at });
  relayToUser(automation.userId, {
    type: 'automation:run_completed',
    threadId: '',
    data: {
      automationId: automation.id,
      runId,
      status: 'failed',
      hasFindings: false,
      summary,
      failure,
    },
  });
  log.warn('Automation run could not start', {
    namespace: 'automation',
    automationId: automation.id,
    runId,
    reason: error.message,
  });
  return error;
}

/** One periodic sweep. A failure is logged, never thrown into the timer. */
function sweepStaleRuns(): Promise<void> {
  return logFailure(
    failStaleRuns()
      .then(() => resumeOpeningRuns(deps?.issues))
      .then(() => endOverdueAnswers(deps?.issues))
      .then(() => clearEndedWorkspaces(now()))
      .then(pruneOccurrenceClaims)
      .then(() => closeFinishedPermanentIssues(deps?.issues ?? liveIssueDeps, now())),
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

const LOST_CHECK_SUMMARY = 'The check was interrupted: the server stopped while it ran';

/**
 * End the runs nothing will end: one whose thread never reported a terminal
 * status, and one whose check is past its deadline because the server that
 * followed it stopped. A completion that lands after the select wins.
 */
async function failStaleRuns(): Promise<void> {
  const at = now();
  const cutoff = new Date(at.getTime() - STALE_RUN_MS).toISOString();
  const { automationRuns: runs, automations } = schema;
  const stale = await dbAll<{
    id: string;
    threadId: string | null;
    status: string;
    automationId: string;
    userId: string;
  }>(
    db
      .select({
        id: runs.id,
        threadId: runs.threadId,
        status: runs.status,
        automationId: runs.automationId,
        userId: automations.userId,
      })
      .from(runs)
      .innerJoin(automations, eq(automations.id, runs.automationId))
      .where(
        or(
          and(eq(runs.status, 'running'), lt(runs.startedAt, cutoff)),
          and(eq(runs.status, 'checking'), lt(runs.checkDeadlineAt, at.toISOString())),
        ),
      )
      .orderBy(asc(runs.startedAt)),
  );
  let failed = 0;
  for (const run of stale) {
    // The sweep also runs while browsers are open: the owner's are told.
    const automation = { id: run.automationId, userId: run.userId };
    // The agent of a run that was checking never started: its thread goes.
    const lostCheck = run.status === 'checking';
    const ended = await endRun(
      automation,
      { id: run.id, threadId: lostCheck ? null : run.threadId },
      'failed',
      { summary: lostCheck ? LOST_CHECK_SUMMARY : STALE_RUN_SUMMARY, failure: 'lost', at },
    );
    if (ended) failed++;
  }
  if (failed) {
    log.warn('Marked stale automation runs as failed', { namespace: 'automation', count: failed });
  }
}
