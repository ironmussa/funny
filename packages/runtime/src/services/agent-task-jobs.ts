/**
 * @domain subdomain: Jobs
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: RuntimeServiceProvider, WSBroker
 *
 * The agent CLI's own background tasks (a Claude Bash with
 * `run_in_background`, a background subagent) as the thread's jobs, kind
 * `agent_task`: the thread shows them with the same chip and list as the
 * commands of `funny_run_command`, opens their output and can stop them.
 *
 * Unlike a command, funny does not own the process: the agent's CLI starts it,
 * waits for it and wakes the agent when it ends. So a task's job is written
 * from what the agent announces (`background_task_started` / `_ended`), its
 * log is the file the CLI writes its output to, its cancel asks the agent to
 * stop it, and it ends with the agent's process. The scanner of
 * `agent-job-manager.ts` never derives its status nor wakes the agent for it.
 */

import type {
  CLIBackgroundTaskEndedMessage,
  CLIBackgroundTaskStartedMessage,
} from '@funny/core/agents';
import type { Job, JobStatus } from '@funny/shared';
import { errorMessage } from '@funny/shared/errors';
import { nanoid } from 'nanoid';

import { log } from '../lib/logger.js';
import { stopAgentBackgroundTask } from './agent-runner-control.js';
import { recordTaskOutputFile } from './job-files.js';
import { getServices } from './service-registry.js';
import { wsBroker } from './ws-broker.js';

const NS = 'agent-task-job';

/** A task's job, by job id, while its agent's process lives. Lost on restart, as the tasks are. */
interface TrackedTask {
  threadId: string;
  userId: string;
  taskId: string;
  job: Job;
}

const tracked = new Map<string, TrackedTask>();

function findTracked(threadId: string, taskId: string): TrackedTask | undefined {
  for (const entry of tracked.values()) {
    if (entry.threadId === threadId && entry.taskId === taskId) return entry;
  }
  return undefined;
}

/** The job status a task's end is recorded as. */
export function jobStatusOfTaskEnd(status: CLIBackgroundTaskEndedMessage['status']): JobStatus {
  switch (status) {
    case 'completed':
      return 'exited';
    case 'failed':
      return 'failed';
    default:
      return 'killed';
  }
}

/** The event a job is emitted with, by its status. */
const JOB_EVENT = {
  running: 'job:created',
  exited: 'job:exited',
  failed: 'job:exited',
  killed: 'job:killed',
  cancelled: 'job:cancelled',
  orphaned: 'job:updated',
} as const satisfies Record<JobStatus, string>;

function emit(job: Job): void {
  wsBroker.emitToUser(job.userId, {
    type: JOB_EVENT[job.status],
    threadId: job.threadId,
    data: { job },
  });
}

/** Records a task the agent started in the background as a running job of its thread. */
export async function recordAgentTaskStarted(
  threadId: string,
  userId: string | undefined,
  msg: CLIBackgroundTaskStartedMessage,
): Promise<void> {
  // Without its owner the job could be shown to no one.
  if (!userId || findTracked(threadId, msg.taskId)) return;
  const now = new Date().toISOString();
  const job: Job = {
    id: nanoid(),
    threadId,
    userId,
    command: msg.command,
    cwd: null,
    label: msg.description,
    pid: null,
    // Shown only: the log is read from the file recorded below (`job-files.ts`).
    logPath: msg.outputFile ?? '',
    exitPath: '',
    kind: 'agent_task',
    status: 'running',
    exitCode: null,
    startedAt: now,
    updatedAt: now,
  };
  if (msg.outputFile) recordTaskOutputFile(job.id, msg.outputFile);
  tracked.set(job.id, { threadId, userId, taskId: msg.taskId, job });
  await getServices().jobs.insertJob(job);
  emit(job);
  log.info('Agent task recorded', {
    namespace: NS,
    threadId,
    jobId: job.id,
    taskId: msg.taskId,
    taskType: msg.taskType,
  });
}

/** Records the end of a task the agent announced. */
export async function recordAgentTaskEnded(
  threadId: string,
  msg: CLIBackgroundTaskEndedMessage,
): Promise<void> {
  const entry = findTracked(threadId, msg.taskId);
  if (!entry) return;
  await endTrackedTask(entry, jobStatusOfTaskEnd(msg.status));
}

async function endTrackedTask(entry: TrackedTask, status: JobStatus): Promise<void> {
  tracked.delete(entry.job.id);
  await endAgentTaskJob(entry.job, status);
}

/**
 * Writes the end of an agent task's job; nothing when it already ended (a
 * cancel stands). Emitted to the user like a command's end, without waking
 * the agent: its own CLI does.
 */
export async function endAgentTaskJob(job: Job, status: JobStatus): Promise<void> {
  const applied = await getServices().jobs.updateJob(job.id, { status });
  if (!applied) return;
  emit({ ...job, status, updatedAt: new Date().toISOString() });
  log.info('Agent task ended', { namespace: NS, jobId: job.id, status });
}

/**
 * The thread's agent process ended or was replaced: its CLI took its
 * background tasks with it, so their jobs end as killed.
 */
export async function endAgentTaskJobs(threadId: string): Promise<void> {
  const own = [...tracked.values()].filter((entry) => entry.threadId === threadId);
  await Promise.all(
    own.map((entry) =>
      endTrackedTask(entry, 'killed').catch((err) =>
        log.warn('Agent task end failed', {
          namespace: NS,
          jobId: entry.job.id,
          error: errorMessage(err),
        }),
      ),
    ),
  );
}

/**
 * Asks the agent to stop the task of a job (`cancelJob`). The agent's CLI
 * reports the end; the cancel is recorded by the caller either way.
 */
export async function stopAgentTask(job: Pick<Job, 'id'>): Promise<void> {
  const entry = tracked.get(job.id);
  if (!entry) return;
  tracked.delete(job.id);
  const stopped = await stopAgentBackgroundTask(entry.threadId, entry.taskId).catch(() => false);
  if (!stopped) {
    log.warn('Agent task could not be stopped', {
      namespace: NS,
      jobId: job.id,
      taskId: entry.taskId,
    });
  }
}

/** Test seam: forget every tracked task. */
export function resetAgentTaskJobsForTests(): void {
  tracked.clear();
}
