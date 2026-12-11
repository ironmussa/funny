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
