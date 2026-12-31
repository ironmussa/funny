/**
 * @domain subdomain: Jobs
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: RuntimeServiceProvider, ThreadMessaging, WSBroker
 *
 * Agent jobs — funny-owned detached background processes launched via the
 * `funny_run_command` tool.
 *
 * The process is launched with Node's `detached: true` (the session-leader /
 * setsid equivalent) + `unref()` + stdio closed, so it leaves the agent/runner
 * process subtree and is reparented to init — surviving turn end, harness
 * reaping, and runner restart. Output goes to a logfile; a wrapper writes
 * `EXIT=$?` to an exitfile on completion.
 *
 * Status is re-derived (NOT held as a child handle) from the exitfile + pid
 * liveness, so it survives a runner restart. The same heartbeat cadence as the
 * watcher scanner polls running jobs and wakes the agent on completion, and
 * while a job runs when it has something to report (`job-check-in.ts`).
 */

import { spawn } from 'child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';

import { SHELL } from '@funny/core/git';
import { worktreePortEnv } from '@funny/core/ports';
import type {
  AgentModel,
  Job,
  JobKind,
  JobLogChunk,
  JobStatus,
  PermissionMode,
} from '@funny/shared';
import { errorMessage } from '@funny/shared/errors';
import { isAgentTaskJob, jobHoldsThread } from '@funny/shared/job-kinds';
import { parseStoredJson } from '@funny/shared/json-validation';
import { buildChildEnv } from '@funny/shared/lib/child-env';
import { DEFAULT_MODEL, DEFAULT_PERMISSION_MODE, DEFAULT_PROVIDER } from '@funny/shared/models';
import { nanoid } from 'nanoid';

import { hostRunnerEnv } from '../lib/host-runner-port.js';
import { log } from '../lib/logger.js';
import { metric, recordHistogram } from '../lib/telemetry.js';
import { isAgentRunning, startAgent } from './agent-runner-control.js';
import { secretFilesDirFor } from './agent-startup/secret-files.js';
import { endAgentTaskJob, stopAgentTask } from './agent-task-jobs.js';
import {
  type CheckInPolicy,
  type CheckInReason,
  type CheckInRecord,
  type CheckInWatch,
  DEFAULT_CHECK_IN_POLICY,
  checkInRecordSchema,
  dueCheckIn,
  newWatch,
  observe,
  renderCheckIn,
} from './job-check-in.js';
import { jobDir, localJob, recordJobPid } from './job-files.js';
import { buildLogTail } from './job-log-tail.js';
import { readLogChunk, readLogSpan, sealJobLog } from './job-log.js';
import { jobRedaction, keepJobSecrets } from './job-secrets.js';
import { createScanFailureLog } from './scan-failure-log.js';
import { isServerSessionActive, onServerSessionActive } from './server-session.js';
import { getServices } from './service-registry.js';
import { shutdownManager, ShutdownPhase } from './shutdown-manager.js';
import { resolveThreadCwd } from './thread-context.js';
import { threadEventBus } from './thread-event-bus.js';
import { withWakeHeld } from './thread-service/rewind-claims.js';
import { wsBroker } from './ws-broker.js';

/**
 * @domain subdomain: Jobs
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: RuntimeServiceProvider, ThreadMessaging, WSBroker
 *
 * Agent jobs — funny-owned detached background processes launched via the
 * `funny_run_command` tool.
 *
 * The process is launched with Node's `detached: true` (the session-leader /
 * setsid equivalent) + `unref()` + stdio closed, so it leaves the agent/runner
 * process subtree and is reparented to init — surviving turn end, harness
 * reaping, and runner restart. Output goes to a logfile; a wrapper writes
 * `EXIT=$?` to an exitfile on completion.
 *
 * Status is re-derived (NOT held as a child handle) from the exitfile + pid
 * liveness, so it survives a runner restart. The same heartbeat cadence as the
 * watcher scanner polls running jobs and wakes the agent on completion, and
 * while a job runs when it has something to report (`job-check-in.ts`).
 */

const HEARTBEAT_MS = 5_000;
/** The most output one report reads, and the lines of it the agent is shown. */
const CHECK_IN_READ_BYTES = 64 * 1024;
const CHECK_IN_LINES = 40;
const NS = 'agent-job';

let scanner: ReturnType<typeof setTimeout> | null = null;
let started = false;
let scanning = false;
let scanRequested = false;
let unsubscribeSession: (() => void) | null = null;
const scanFailures = createScanFailureLog(NS);

function emit(
  userId: string,
  type: 'job:created' | 'job:exited' | 'job:killed' | 'job:cancelled' | 'job:updated',
  job: Job,
): void {
  wsBroker.emitToUser(userId, { type, threadId: job.threadId, data: { job } });
}

// ── End waiters ──────────────────────────────────────────────────

/** Resolvers waiting for a job of this process to end, by job id. */
const endWaiters = new Map<string, Array<() => void>>();

/**
 * Resolves when the job ends (exits, is killed or cancelled) while this runner
 * process runs; a runner restart forgets it. The `checks` queue releases a
 * background run's place with it (openspec worktree-setup-queue, D4).
 */
export function whenJobEnds(jobId: string): Promise<void> {
  return new Promise((resolve) => {
    const waiting = endWaiters.get(jobId) ?? [];
    waiting.push(resolve);
    endWaiters.set(jobId, waiting);
  });
}

function settleEndWaiters(jobId: string): void {
  const waiting = endWaiters.get(jobId);
  endWaiters.delete(jobId);
  for (const resolve of waiting ?? []) resolve();
}

// ── Spawn ────────────────────────────────────────────────────────

export interface SpawnArgs {
  threadId: string;
  userId: string;
  command: string;
  /** Required: without one the command would run in the runner's own directory. */
  cwd: string;
  label?: string;
  /**
   * When the job reports to its agent while it runs (`job-check-in.ts`): the
   * defaults, with the fields given here replaced. False for a job that
   * reports only its end.
   */
  checkIn?: Partial<CheckInPolicy> | false;
  /**
   * `service` for a process that runs until stopped (an emulator, a dev server):
   * it never holds its thread, and it does not report its silence unless asked.
   */
  kind?: JobKind;
  /** Over the environment the job inherits, under what funny sets: only what funny's own command needs, such as a check's secrets. */
  env?: Readonly<Record<string, string>>;
}

/** Whether one of the thread's running jobs keeps it working (`jobHoldsThread`). */
export async function threadHasHoldingJob(threadId: string): Promise<boolean> {
  // A command that ended during the agent's turn holds it until its wake runs.
  if (pendingWakes.has(threadId)) return true;
  const running = await getServices().jobs.listRunningJobs();
  return running.some((job) => job.threadId === threadId && jobHoldsThread(job));
}

/**
 * `file` as a single-quoted bash word. On Windows the path goes with forward
 * slashes: Git Bash does not read `C:\Users\…` as an absolute path, so a
 * redirect to it created a file named after it in the job's cwd, the real
 * exitfile never appeared and every job was reported killed.
 */
function bashPath(file: string, platform: NodeJS.Platform): string {
  const path = platform === 'win32' ? file.replace(/\\/g, '/') : file;
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/**
 * The bash command a job runs: the command with stdout+stderr to the logfile,
 * then its exit code to the exitfile. The exitfile's presence/absence is what
 * later distinguishes a clean finish from an external kill.
 */
export function jobWrapper(
  command: string,
  logPath: string,
  exitPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const logFile = bashPath(logPath, platform);
  const exitFile = bashPath(exitPath, platform);
  return `(${command}) > ${logFile} 2>&1; echo "EXIT=$?" > ${exitFile}`;
}

/**
 * The bash that runs a job. On Windows bare `bash` can be WSL's
 * (`System32\bash.exe`), which cannot write to `C:/…`: Git Bash, as core's
 * `SHELL` resolves it. Elsewhere bash, not `sh`: agent commands may use bash.
 */
export function jobShell(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? SHELL : 'bash';
}

/**
 * A job's environment. An agent-provided command never inherits the runner's
 * secrets (security M8), and it is started by the runner, not by the agent, so
 * it has none of the agent's variables either. It does get the path of the
 * thread's secret files: the agent is told to read a requested secret as
 * `$FUNNY_SECRET_FILES_DIR/<id>`, and a command that did so found the variable
 * empty and no file. A path, never a value; ids that fail their shape check
 * leave it out. And it names this runner's port, so that a runner the command
 * starts refuses to take it (`host-runner-port.ts`), and the ports of the
 * worktree it runs in. `extra` wins over what is inherited, never over those.
 */
export function jobEnv(
  threadId: string,
  userId: string,
  cwd: string,
  extra: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  // An inherited value (a runner started from a funny thread) names another
  // thread's folder: never pass it on.
  const { FUNNY_SECRET_FILES_DIR: _inherited, ...env } = buildChildEnv({
    ...extra,
    ...worktreePortEnv(cwd),
    ...hostRunnerEnv(),
  });
  try {
    return { ...env, FUNNY_SECRET_FILES_DIR: secretFilesDirFor(userId, threadId) };
  } catch {
    return env;
  }
}

export async function spawnJob(args: SpawnArgs): Promise<Job> {
  const id = nanoid();
  const dir = jobDir(id);
  mkdirSync(dir, { recursive: true });
  const logPath = join(dir, 'log');
  const exitPath = join(dir, 'exit');

  const wrapper = jobWrapper(args.command, logPath, exitPath);

  // detached:true → new session/group leader (setsid equivalent); stdio ignored
  // and unref() so the process is fully decoupled and survives the runner.
  const owner = { id, threadId: args.threadId, userId: args.userId };
  keepJobSecrets(owner);
  const { redact } = jobRedaction(owner);

  const child = spawn(jobShell(), ['-c', wrapper], {
    cwd: args.cwd,
    env: jobEnv(args.threadId, args.userId, args.cwd, args.env),
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  const pid = child.pid ?? null;
  recordJobPid(id, pid);

  const now = new Date().toISOString();
  const job: Job = {
    id,
    threadId: args.threadId,
    userId: args.userId,
    command: redact(args.command),
    cwd: args.cwd,
    label: args.label ?? null,
    pid,
    logPath,
    exitPath,
    kind: args.kind ?? 'command',
    status: 'running',
    exitCode: null,
    startedAt: now,
    updatedAt: now,
  };
  writeCheckInRecord(job, {
    policy: args.checkIn === false ? null : checkInPolicyFor(args.kind, args.checkIn),
    reports: 0,
    reportedBytes: 0,
  });
  await getServices().jobs.insertJob(job);
  armScanner();
  emit(args.userId, 'job:created', job);
  log.info('Job spawned', { namespace: NS, jobId: id, pid, label: args.label });

  return job;
}

/** A service is silent by design: its quiet does not wake the agent unless asked. */
function checkInPolicyFor(kind: JobKind | undefined, given: Partial<CheckInPolicy> = {}) {
  const defaults =
    kind === 'service' ? { ...DEFAULT_CHECK_IN_POLICY, quietMinutes: 0 } : DEFAULT_CHECK_IN_POLICY;
  return { ...defaults, ...given };
}

// ── Status detection (restart-robust: exitfile + pid liveness) ────

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // ESRCH = no such process; EPERM = exists but not ours (still alive).
    // SAFETY: process.kill throws Node system errors (ESRCH / EPERM), which carry `code`.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A job's status read from its exit marker and process, with its exit code when it recorded one. */
interface DerivedJobStatus {
  status: JobStatus;
  exitCode: number | null;
}

export function deriveStatus(job: Pick<Job, 'pid' | 'exitPath'>): DerivedJobStatus {
  if (existsSync(job.exitPath)) {
    const m = readFileSync(job.exitPath, 'utf8').match(/EXIT=(-?\d+)/);
    const code = m ? parseInt(m[1], 10) : null;
    return code === 0 ? { status: 'exited', exitCode: 0 } : { status: 'failed', exitCode: code };
  }
  if (job.pid != null && isAlive(job.pid)) return { status: 'running', exitCode: null };
  // No exit marker and the process is gone → killed before it could record exit.
  return { status: 'killed', exitCode: null };
}

// ── Scanner (poll running jobs → detect completion → wake) ────────

/** Without a session nothing is asked: the next active session scans (`startAgentJobs`). */
async function scanOnce(): Promise<void> {
  if (!started || !isServerSessionActive()) return;
  if (scanning) {
    scanRequested = true;
    return;
  }
  scanning = true;
  scanRequested = false;
  let hasRunningJobs = false;
  try {
    const running = await getServices().jobs.listRunningJobs();
    scanFailures.answered();
    if (!started) return;
    forgetWatchesExcept(running);
    for (const listed of running) {
      const job = localJob(listed);
      if (isAgentTaskJob(job)) {
        await settleAgentTaskJob(job);
        continue;
      }
      const { status, exitCode } = deriveStatus(job);
      if (status === 'running') {
        hasRunningJobs = true;
        await checkIn(job).catch((err) =>
          log.error('Job check-in failed', {
            namespace: NS,
            jobId: job.id,
            error: errorMessage(err),
          }),
        );
        continue;
      }
      await onTerminal(job, status, exitCode).catch((err) =>
        log.error('Job completion handling failed', {
          namespace: NS,
          jobId: job.id,
          error: errorMessage(err),
        }),
      );
    }
    // Wakes of commands that ended during a turn: sent once that turn is over.
    for (const threadId of [...pendingWakes.keys()]) await deliverPendingWake(threadId);
    if (pendingWakes.size > 0) hasRunningJobs = true;
  } catch (err) {
    // A transient repository error must not permanently disable monitoring.
    hasRunningJobs = true;
    scanFailures.failed('Job scan failed', err);
  } finally {
    scanning = false;
    if (hasRunningJobs || scanRequested) armScanner();
  }
}

/**
 * Completions of commands that ended while their agent's turn was open, by
 * thread: the end is recorded at once (the command no longer shows as running),
 * and the wake waits for the turn to end.
 *
 * The open turn cannot receive the completion (the agent never reads the tool
 * card), and a turn about to end would drop it: #542's agent ended its turn
 * saying it would push once the job finished, the job ended 150 ms before the
 * turn did, and the agent was never woken. A pending wake holds the thread
 * `running` like a running command (`threadHasHoldingJob`, `heldByCommand`),
 * so the issue factory does not move on before the agent has read it.
 *
 * Kept in memory: after a runner restart the thread is resumed anyway, and the
 * command's card is already in it. (Before, such a job stayed `running` until
 * the turn ended: an agent that relaunched a command several times in one long
 * turn showed every finished attempt as still running.)
 */
const pendingWakes = new Map<string, string[]>();

/** Whether a thread has a command completion waiting for its agent's turn to end. */
export function hasPendingWake(threadId: string): boolean {
  return pendingWakes.has(threadId);
}

/**
 * Wake the thread's agent with the completions waiting for it, once no turn is
 * open: one wake for all of them, so several commands that ended in one turn
 * start one turn, not one each.
 */
async function deliverPendingWake(threadId: string): Promise<void> {
  await withWakeHeld(threadId, () => wakeWithPending(threadId));
}

async function wakeWithPending(threadId: string): Promise<void> {
  if (waking.has(threadId) || isTurnOpen(threadId)) return;
  const completions = pendingWakes.get(threadId);
  if (!completions) return;
  pendingWakes.delete(threadId);
  // The thread is `running` and stays so until the woken turn runs: a settle
  // in between (another command cancelled) must not end it under that start.
  waking.add(threadId);
  let wakeFailed = false;
  try {
    await wakeAgent(threadId, completions.join('\n\n---\n\n'));
    if (completions.length > 1) {
      recordHistogram('job.wake_batched', completions.length, { unit: '1' });
    }
  } catch (err) {
    wakeFailed = true;
    log.error('Job wake failed to start agent', {
      namespace: NS,
      threadId,
      completions: completions.length,
      error: errorMessage(err),
    });
  } finally {
    waking.delete(threadId);
  }
  if (wakeFailed) await settleHeldThread(threadId, 'wake-failed');
}

/**
 * Whether a turn of the thread's agent is open: a live process that has not
 * delivered its result (`HeldRunPort.isTurnOpen`). A process idling after its
 * result is not a turn: Codex and Claude keep theirs warm until the idle reaper
 * (10 to 30 minutes), and a job that waited for it would hold its thread
 * `running` and wake its agent that much later. Without the runner's port (in
 * isolation), a live process counts as a turn.
 */
function isTurnOpen(threadId: string): boolean {
  return heldRuns ? heldRuns.isTurnOpen(threadId) : isAgentRunning(threadId);
}

/**
 * An agent task's job has no process of funny's to read (`agent-task-jobs.ts`):
 * it ends with its agent. One still running while its agent is not (the runner
 * restarted, or an end was missed) ended with that agent: killed, without a wake.
 */
async function settleAgentTaskJob(job: Job): Promise<void> {
  if (isAgentRunning(job.threadId)) return;
  await endAgentTaskJob(job, 'killed').catch((err) =>
    log.error('Agent task job settle failed', {
      namespace: NS,
      jobId: job.id,
      error: errorMessage(err),
    }),
  );
}

function armScanner(): void {
  if (!started) return;
  if (scanning) {
    scanRequested = true;
    return;
  }
  if (scanner) return;
  scanner = setTimeout(() => {
    scanner = null;
    void scanOnce();
  }, HEARTBEAT_MS);
}

// ── Check-ins (a running job reports to its agent) ───────────────

/** Running jobs' watches, by job id. Rebuilt from the first scan after a restart. */
const watches = new Map<string, CheckInWatch>();

function forgetWatchesExcept(running: Array<Pick<Job, 'id'>>): void {
  if (watches.size === 0) return;
  const ids = new Set(running.map((job) => job.id));
  for (const id of watches.keys()) if (!ids.has(id)) watches.delete(id);
}

function checkInRecordPath(job: Pick<Job, 'logPath'>): string {
  return join(dirname(job.logPath), 'check-in.json');
}

function writeCheckInRecord(job: Pick<Job, 'logPath'>, record: CheckInRecord): void {
  writeFileSync(checkInRecordPath(job), JSON.stringify(record));
}

/** A job's record; one without a readable record (started before check-ins) gets the defaults. */
function readCheckInRecord(job: Pick<Job, 'logPath'>): CheckInRecord {
  try {
    const parsed = parseStoredJson(
      checkInRecordSchema,
      readFileSync(checkInRecordPath(job), 'utf8'),
      'job check-in record',
    );
    if (parsed.ok) return parsed.value;
  } catch {
    // No record file: the defaults below.
  }
  return { policy: DEFAULT_CHECK_IN_POLICY, reports: 0, reportedBytes: 0 };
}

function logBytes(logPath: string): number {
  try {
    return statSync(logPath).size;
  } catch {
    return 0;
  }
}

/**
 * One scan of a running job: note whether its log grew, and report to its
 * agent when `dueCheckIn` says so. Never during a turn: the report starts one.
 */
async function checkIn(job: Job): Promise<void> {
  const record = readCheckInRecord(job);
  const { policy } = record;
  if (!policy) return;

  const now = Date.now();
  const size = logBytes(job.logPath);
  const agentRunning = isTurnOpen(job.threadId);
  const watch = observe(watches.get(job.id) ?? newWatch(now, size), {
    now,
    logBytes: size,
    agentRunning,
  });
  watches.set(job.id, watch);
  if (agentRunning) return;

  // Only a pattern needs the output to decide; the others read it to report.
  keepJobSecrets(job);
  const redaction = jobRedaction(job);
  const unreported = () =>
    readLogSpan(
      job.logPath,
      { from: record.reportedBytes, to: size, maxBytes: CHECK_IN_READ_BYTES },
      redaction,
    );
  const reason = dueCheckIn(
    { reports: record.reports, policy },
    watch,
    now,
    policy.pattern ? unreported() : '',
  );
  if (!reason) return;
  await withWakeHeld(job.threadId, () =>
    sendReport({ job, policy, reports: record.reports + 1, watch, now, size, reason, unreported }),
  );
}

/** Report a running job to its agent, unless a turn opened since it was due. */
async function sendReport(due: {
  job: Job;
  policy: CheckInPolicy;
  /** Reports sent, this one included. */
  reports: number;
  watch: CheckInWatch;
  now: number;
  /** Bytes of the log this report covers up to. */
  size: number;
  reason: CheckInReason;
  unreported: () => string;
}): Promise<void> {
  const { job, policy, reports, watch, now, size, reason, unreported } = due;
  if (isTurnOpen(job.threadId)) return;

  // Recorded before the wake: a wake that fails is not repeated every scan.
  writeCheckInRecord(job, { policy, reports, reportedBytes: size });
  watches.set(job.id, { ...watch, heardAt: now, quietReported: true });

  const text = unreported();
  const output = text.trim() ? buildLogTail(text, CHECK_IN_LINES) : '';
  log.info('Job check-in', { namespace: NS, jobId: job.id, reason, reports });
  await persistToolCard(job, output || '(no new output)');
  await wakeAgent(
    job.threadId,
    renderCheckIn({
      job,
      reason,
      policy,
      elapsedMs: now - Date.parse(job.startedAt),
      output,
      reports,
    }),
  );
}

async function onTerminal(job: Job, status: JobStatus, exitCode: number | null): Promise<void> {
  watches.delete(job.id);
  const applied = await getServices().jobs.updateJob(job.id, { status, exitCode });
  if (!applied) {
    // Cancelled since the scan read it: the cancel stands and the agent is not woken.
    log.info('Job no longer running, completion ignored', { namespace: NS, jobId: job.id });
    return;
  }
  const finished: Job = { ...job, status, exitCode };
  settleEndWaiters(job.id);
  emit(job.userId, status === 'killed' ? 'job:killed' : 'job:exited', finished);
  log.info('Job finished', { namespace: NS, jobId: job.id, status, exitCode });

  const { redact } = jobRedaction(finished);
  const tail = tailLog(finished.logPath, redact);
  sealLog(finished);
  const completion = renderCompletion(finished, tail);
  // The card shows the job's own output; its status, exit code and command are
  // in its input. The agent gets the whole completion message.
  await persistToolCard(finished, tail);

  // Wake the agent with the verdict + log tail, without persisting a user
  // message: now when it is idle, else once its turn ends (`pendingWakes`).
  pendingWakes.set(job.threadId, [...(pendingWakes.get(job.threadId) ?? []), completion]);
  await deliverPendingWake(job.threadId);
}

// ── Ending a held thread ─────────────────────────────────────────

/**
 * What the job manager needs from the agent runner to end a held thread
 * (`agent-runner.ts` registers it): whether a turn of the thread's agent is
 * open (a live process that has not delivered its result: an idle warm process
 * is not a turn), and the run's end (`AgentEventRouter.completeHeldRun`).
 */
export interface HeldRunPort {
  isTurnOpen(threadId: string): boolean;
  /** Ends a `running` thread as `completed` with the run's end effects; false when it was not `running`. */
  complete(threadId: string): Promise<boolean>;
}

let heldRuns: HeldRunPort | null = null;

export function registerHeldRunPort(port: HeldRunPort | null): void {
  heldRuns = port;
}

/** Why a held thread is being settled (the `thread.held_settled` metric). */
export type HeldSettleCause = 'command-gone' | 'wake-failed' | 'turn-ended';

/** Threads whose agent a job's end is starting. */
const waking = new Set<string>();
/** Threads being settled: two commands cancelled at once end the thread once. */
const settling = new Set<string>();

/**
 * A command stopped holding its thread (cancelled, released to a service, its
 * wake failed, or it went away as its agent's turn ended): when no turn is
 * open or starting and no other command holds, the thread, kept `running`
 * since that turn ended (openspec `thread-running-while-command-holds`), ends
 * as `completed`, and `agent:completed` sends the follow-ups queued behind the
 * command. A thread that had already ended (the user's Stop) only has its
 * queue drained.
 *
 * The check and the write are serialized per thread in this process, the only
 * writer of this transition; the data channel has no compare-and-set.
 */
export async function settleHeldThread(threadId: string, cause: HeldSettleCause): Promise<void> {
  if (waking.has(threadId) || settling.has(threadId)) return;
  const port = heldRuns;
  // A turn that is open decides the thread's status when it ends.
  if (isTurnOpen(threadId)) return;
  // The turn ended with completions waiting for it: they start the next one.
  if (pendingWakes.has(threadId)) {
    await deliverPendingWake(threadId);
    return;
  }
  settling.add(threadId);
  try {
    if (await threadHasHoldingJob(threadId)) return;
    const ended = port ? await port.complete(threadId) : false;
    if (ended) {
      metric('thread.held_settled', 1, { unit: '1', type: 'sum', attributes: { cause } });
      log.info('Held thread ended', { namespace: NS, threadId, cause });
      return;
    }
    // Already ended: no turn will end to drain the queue, so drain it now.
    threadEventBus.emit('thread:jobs-settled', { threadId });
  } finally {
    settling.delete(threadId);
  }
}

/** The `Command` card of a job's report or end: its state in the input, its output below. */
async function persistToolCard(job: Job, output: string): Promise<void> {
  const messageId = await getServices().threads.insertMessage({
    threadId: job.threadId,
    role: 'assistant',
    content: '',
    author: 'background',
  });
  const input = renderCompletionToolInput(job);
  const toolCallId = await getServices().threads.insertToolCall({
    messageId,
    name: 'Command',
    input: JSON.stringify(input),
    author: 'background',
  });
  await getServices().threads.updateToolCallOutput(toolCallId, output);

  emitTool(job.userId, job.threadId, {
    type: 'agent:tool_call',
    data: { toolCallId, messageId, name: 'Command', input, author: 'background' },
  });
  emitTool(job.userId, job.threadId, {
    type: 'agent:tool_output',
    data: { toolCallId, output },
  });
}

function emitTool(
  userId: string,
  threadId: string,
  event:
    | {
        type: 'agent:tool_call';
        data: {
          toolCallId: string;
          messageId: string;
          name: string;
          input: CompletionToolInput;
          author: string;
        };
      }
    | { type: 'agent:tool_output'; data: { toolCallId: string; output: string } },
): void {
  wsBroker.emitToUser(userId, { ...event, threadId });
}

/** Starts the idle agent with `prompt`, without a user message in the thread. */
async function wakeAgent(threadId: string, prompt: string): Promise<void> {
  const thread = await getServices().threads.getThread(threadId);
  if (!thread) throw new Error('Thread not found');

  const project = thread.projectId
    ? await getServices().projects.getProject(thread.projectId)
    : null;
  const cwdResult = resolveThreadCwd(thread, project ? { path: project.path } : null);
  if (cwdResult.isErr()) throw new Error(cwdResult.error.message);

  const started = await startAgent(
    threadId,
    prompt,
    cwdResult.value,
    // SAFETY: threads.model holds a model id validated by agentModelSchema when the thread
    // was created or updated; ids of dynamic-catalog providers (pi, cursor, ...) are not in
    // the AgentModel union and are passed through unchanged by resolveModelId.
    (thread.model || DEFAULT_MODEL) as AgentModel,
    // SAFETY: threads.permission_mode is only written from permissionModeSchema-validated
    // input, whose values are exactly the PermissionMode union.
    (thread.permissionMode || DEFAULT_PERMISSION_MODE) as PermissionMode,
    undefined,
    undefined,
    undefined,
    thread.provider || DEFAULT_PROVIDER,
    undefined,
    true,
  );
  if (started.isErr()) throw new Error(started.error.message);
}

/** Redacted before it is cut: half a value would not be found. */
function tailLog(logPath: string, redact: (text: string) => string, maxLines = 50): string {
  if (!existsSync(logPath)) return '(no output captured)';
  return buildLogTail(redact(readFileSync(logPath, 'utf8')), maxLines);
}

/** What wakes the agent: the verdict, the command and the log tail. */
function renderCompletion(job: Job, tail: string): string {
  const name = job.label ? `"${job.label}"` : job.id;
  const verdict =
    // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
    job.status === 'exited'
      ? 'finished successfully (exit 0)'
      : job.status === 'failed'
        ? `exited with code ${job.exitCode}`
        : 'was killed before it could record an exit (likely terminated externally)';
  return (
    `⚙️ Command ${name} ${verdict}.\n\n` +
    `Command: ${job.command}\n\n` +
    `Last output:\n${tail}\n\n` +
    // Not a request to stop: an unattended agent read "or conclude" as one and
    // ended its turn before committing (#619).
    `This is the automatic notice that the command ended, not a message from the user. ` +
    `Re-check and continue with your task; conclude only once the task is done.`
  );
}

/** The input shown on a job's `Command` tool card. */
type CompletionToolInput = Pick<Job, 'label' | 'command' | 'cwd' | 'status' | 'exitCode'> & {
  jobId: Job['id'];
};

function renderCompletionToolInput(job: Job): CompletionToolInput {
  return {
    jobId: job.id,
    label: job.label,
    command: job.command,
    cwd: job.cwd,
    status: job.status,
    exitCode: job.exitCode,
  };
}

// ── Cancel / list ────────────────────────────────────────────────

/**
 * Cancel a running job: signal its process group, then mark cancelled. Answers
 * the job's status afterwards (`cancelled`, or how it had already ended), or
 * null when the caller has no such job.
 */
export async function cancelJob(
  jobId: string,
  userId: string,
  /** The thread's own Stop is ending it: only the queue is drained here. */
  opts: { threadStopped?: boolean } = {},
): Promise<JobStatus | null> {
  const job = await getServices().jobs.getJob(jobId);
  if (!job || job.userId !== userId) return null;
  // A finished job keeps its outcome, and its pid may belong to another process by now.
  if (job.status !== 'running') return job.status;
  if (isAgentTaskJob(job)) await stopAgentTask(job);
  else signalLocalJob(job);
  watches.delete(jobId);
  const applied = await getServices().jobs.updateJob(jobId, { status: 'cancelled' });
  if (!applied) {
    // It ended while being cancelled: report how.
    const ended = await getServices().jobs.getJob(jobId);
    return ended?.status ?? null;
  }
  settleEndWaiters(jobId);
  sealLog(localJob(job));
  emit(userId, 'job:cancelled', { ...job, status: 'cancelled' });
  log.info('Job cancelled', { namespace: NS, jobId });
  if (opts.threadStopped) {
    if (!isAgentRunning(job.threadId)) {
      threadEventBus.emit('thread:jobs-settled', { threadId: job.threadId });
    }
  } else {
    await settleAfter(job.threadId, 'command-gone');
  }
  return 'cancelled';
}

const SEAL_AGAIN_MS = [1_000, 5_000, 15_000];

/**
 * The end of a job's secrets (`sealJobLog`), again after a while: a command's
 * processes can print after it was cancelled or exited.
 */
function sealLog(job: Job): void {
  const attempt = <T>(seal: () => T): T | null => {
    try {
      return seal();
    } catch (err) {
      const error = errorMessage(err);
      log.warn('Secrets left in a job log', { namespace: NS, jobId: job.id, error });
      return null;
    }
  };
  const again = attempt(() => sealJobLog(job));
  if (!again) return;
  for (const delay of SEAL_AGAIN_MS) setTimeout(() => attempt(again), delay).unref();
}

/** Signals a job this runner started and that has not recorded its end (its pid could be reused). */
function signalLocalJob(job: Job): void {
  const local = localJob(job);
  if (local.pid !== null && deriveStatus(local).status === 'running') signalJob(local.pid);
}

/** `settleHeldThread` for a caller whose own result must not depend on it. */
async function settleAfter(threadId: string, cause: HeldSettleCause): Promise<void> {
  await settleHeldThread(threadId, cause).catch((err) =>
    log.error('Settling a held thread failed', {
      namespace: NS,
      threadId,
      cause,
      error: errorMessage(err),
    }),
  );
}

/**
 * Cancel the running commands of one thread (the thread's Stop button: while a
 * command runs the thread counts as working, so Stop ends it too). Its services
 * keep running: they have their own stop. Answers how many were cancelled.
 *
 * The caller's stop ends the thread as `stopped`, a held one included (the
 * agent's stop is recorded with or without a process), so these cancels do not
 * end it as `completed`; they only send what was queued behind the commands.
 */
export async function cancelThreadJobs(threadId: string, userId: string): Promise<number> {
  // Stopped: completions of commands that ended during its turn wake nothing.
  pendingWakes.delete(threadId);
  const running = await getServices().jobs.listRunningJobs();
  const own = running.filter(
    (job) => job.threadId === threadId && job.userId === userId && jobHoldsThread(job),
  );
  const results = await Promise.all(
    own.map((job) => cancelJob(job.id, userId, { threadStopped: true })),
  );
  return results.filter((status) => status === 'cancelled').length;
}

/**
 * Stop waiting for a running command without ending it: it becomes a service
 * (the user's "Don't wait for this" when an agent started an emulator or a
 * server as a command). The thread is no longer working because of it, and the
 * follow-ups queued behind it are sent. Answers the job, or null when the
 * caller has no such running job.
 */
export async function releaseJob(jobId: string, userId: string): Promise<Job | null> {
  const job = await getServices().jobs.getJob(jobId);
  if (!job || job.userId !== userId || job.status !== 'running') return null;
  if (job.kind === 'service') return job;
  const applied = await getServices().jobs.updateJob(jobId, { kind: 'service' });
  if (!applied) return null;
  const released: Job = { ...job, kind: 'service' };
  emit(userId, 'job:updated', released);
  log.info('Job released to a service', { namespace: NS, jobId });
  await settleAfter(job.threadId, 'command-gone');
  return released;
}

/**
 * Asks a job's processes to end. POSIX: SIGTERM to the process group (the
 * detached session). Windows has no process groups and refuses a negative
 * pid, so `taskkill /T` ends the shell and everything it started; without it a
 * cancelled job kept running there.
 */
function signalJob(pid: number, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    killer.on('error', (err) =>
      log.warn('taskkill failed to start', { namespace: NS, pid, error: errorMessage(err) }),
    );
    killer.unref();
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // already gone
  }
}

/**
 * `cancelJob` for the agent of one thread (`funny_stop_command`): only a job that
 * thread started. Null when the thread has no such job.
 */
export async function stopThreadJob(
  jobId: string,
  threadId: string,
  userId: string,
): Promise<JobStatus | null> {
  const job = await getServices().jobs.getJob(jobId);
  if (!job || job.threadId !== threadId) return null;
  return cancelJob(jobId, userId);
}

export async function readJobLog(
  jobId: string,
  userId: string,
  offset = 0,
): Promise<JobLogChunk | null> {
  const job = await getServices().jobs.getJob(jobId);
  if (!job || job.userId !== userId) return null;

  const from = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  const running = job.status === 'running';
  return {
    ...readLogChunk(localJob(job).logPath, from, jobRedaction(job), running),
    status: job.status,
    exitCode: job.exitCode,
  };
}

// ── Lifecycle ────────────────────────────────────────────────────

/**
 * Rehydrate running jobs at each session with the server (the first one and
 * every reconnection), then poll only while at least one job is active.
 * With no running rows there is no timer and no recurring idle DB query.
 */
export function startAgentJobs(): void {
  if (started) return;
  started = true;
  unsubscribeSession = onServerSessionActive(() => void scanOnce());
  void scanOnce();
  log.info('Agent job scanner started', { namespace: NS, heartbeatMs: HEARTBEAT_MS });
}

export function stopAgentJobs(): void {
  started = false;
  unsubscribeSession?.();
  unsubscribeSession = null;
  // Kept in memory only: the runner going down loses them (the thread is resumed).
  pendingWakes.clear();
  scanRequested = false;
  if (scanner) {
    clearTimeout(scanner);
    scanner = null;
  }
}

shutdownManager.register('agent-job-manager', () => stopAgentJobs(), ShutdownPhase.SERVICES);
