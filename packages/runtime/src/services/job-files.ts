/**
 * @domain subdomain: Jobs
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * What this runner knows of a job from its own disk. A job's row lives on the
 * server and was written by a runner, maybe another one (a sandbox, another
 * machine of the user), so its paths and pid are not facts about this machine:
 * read as such, they let whoever wrote the row pick a file to read and a process
 * to signal here. The files of a job are found from its id under this runner's
 * jobs folder, and its pid counts only for a job whose folder is here.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

import type { Job } from '@funny/shared';
import { isAgentTaskJob, isJobId, isJobPid } from '@funny/shared/job-kinds';

import { DATA_DIR } from '../lib/data-dir.js';

export function jobDir(id: string): string {
  return join(DATA_DIR, 'jobs', id);
}

/** Records the process this runner started for a job. */
export function recordJobPid(id: string, pid: number | null): void {
  if (pid !== null) writeFileSync(join(jobDir(id), 'pid'), String(pid));
}

/** Records the file the agent's CLI writes a task's output to (`agent-task-jobs.ts`). */
export function recordTaskOutputFile(id: string, outputFile: string): void {
  mkdirSync(jobDir(id), { recursive: true });
  writeFileSync(join(jobDir(id), 'output-file'), outputFile);
}

function readRecord(id: string, name: string): string | null {
  try {
    return readFileSync(join(jobDir(id), name), 'utf8');
  } catch {
    return null;
  }
}

/** The pid of a job of this runner. One started before pids were recorded has it in its row only. */
function localPid(job: Pick<Job, 'id' | 'pid'>): number | null {
  if (!existsSync(jobDir(job.id))) return null;
  const recorded = readRecord(job.id, 'pid');
  const pid = recorded === null ? job.pid : Number(recorded);
  return isJobPid(pid) ? pid : null;
}

/**
 * `job` with its paths and pid replaced by this runner's own. A job started
 * elsewhere has no process here, and its paths name nothing.
 */
export function localJob<T extends Pick<Job, 'id' | 'pid' | 'kind'>>(
  job: T,
): T & Pick<Job, 'logPath' | 'exitPath' | 'pid'> {
  if (!isJobId(job.id)) return { ...job, logPath: '', exitPath: '', pid: null };
  if (isAgentTaskJob(job)) {
    return { ...job, logPath: readRecord(job.id, 'output-file') ?? '', exitPath: '', pid: null };
  }
  const dir = jobDir(job.id);
  return { ...job, logPath: join(dir, 'log'), exitPath: join(dir, 'exit'), pid: localPid(job) };
}
