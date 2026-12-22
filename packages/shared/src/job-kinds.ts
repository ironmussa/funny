import type { Job } from './types.js';

/**
 * Whether a job keeps its thread working: a running `command` does (a
 * follow-up waits for it, Stop ends it). A `service` runs until stopped and
 * never does. An `agent_task` belongs to the agent's process, which itself
 * waits for it: the agent is what holds the thread. Rows written before job
 * kinds have no kind: commands.
 */
export function jobHoldsThread(job: Pick<Job, 'kind' | 'status'>): boolean {
  return job.status === 'running' && (job.kind === undefined || job.kind === 'command');
}

/**
 * Whether a job is a task of the agent's own CLI (`agent_task`): funny shows
 * it, but never wakes the agent for it or reads its process; the agent's
 * process owns it.
 */
export function isAgentTaskJob(job: Pick<Job, 'kind'>): boolean {
  return job.kind === 'agent_task';
}

/** Whether `value` can be a job's id: one path segment, since it names the job's folder. */
export function isJobId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

/**
 * Whether `value` can be the pid of a job's session leader. Never 0 or 1:
 * signalling the process group of those reaches the caller's own group, or
 * every process of the user.
 */
export function isJobPid(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && value > 1;
}
