/**
 * @domain subdomain: Jobs
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * The secret values a job may print, so that what funny stores and shows of
 * its output is redacted like the agent's own messages.
 *
 * A job outlives the run that started it, the runner process and the 24 hours
 * of a secret file, so it keeps what it could read: its thread's secret files,
 * linked in its own folder until it ends, and in memory the values the run had
 * (those are never written to disk, so a runner restart forgets them).
 */

import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'fs';
import { join } from 'path';

import type { Job } from '@funny/shared';
import { createSecretRedactor, type SecretValue } from '@funny/shared/project-secrets';

import { secretFilesDirFor } from './agent-startup/secret-files.js';
import { jobDir } from './job-files.js';

type JobOwner = Pick<Job, 'id' | 'threadId' | 'userId'>;

/** The values the last start of each thread's agent was given. */
const runSecrets = new Map<string, readonly SecretValue[]>();
/** The values each job of this process may hold, by job id. */
const jobSecrets = new Map<string, readonly SecretValue[]>();

export function noteRunSecrets(threadId: string, values: readonly SecretValue[]): void {
  if (values.length > 0) runSecrets.set(threadId, values);
  else runSecrets.delete(threadId);
}

const keptDir = (jobId: string) => join(jobDir(jobId), 'secrets');

/** The thread's secret files folder, or null for ids it is not made for. */
function threadDir(job: JobOwner): string | null {
  try {
    return secretFilesDirFor(job.userId, job.threadId);
  } catch {
    return null;
  }
}

/** The secret files in a folder; the name of each is in the `<id>.name` file beside it. */
function secretValuesIn(dir: string): SecretValue[] {
  if (!existsSync(dir)) return [];
  const ids = readdirSync(dir).filter((file) => !file.endsWith('.name'));
  return ids.map((id) => {
    const nameFile = join(dir, `${id}.name`);
    const name = existsSync(nameFile) ? readFileSync(nameFile, 'utf8').trim() : '';
    return { name: name || `file:${id}`, value: readFileSync(join(dir, id), 'utf8') };
  });
}

/** Link the thread's current secret files into the job's folder: the sweep then leaves the job's. */
function linkThreadFiles(job: JobOwner): void {
  const from = threadDir(job);
  if (!from || !existsSync(from)) return;
  const to = keptDir(job.id);
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(from)) {
    const target = join(to, name);
    if (existsSync(target)) continue;
    try {
      linkSync(join(from, name), target);
    } catch {
      // Another file system: a private copy.
      copyFileSync(join(from, name), target);
      chmodSync(target, 0o600);
    }
  }
}

/** Keep what a running job can read: when it starts, and again for what came since. */
export function keepJobSecrets(job: JobOwner): void {
  const values = runSecrets.get(job.threadId);
  if (values && !jobSecrets.has(job.id)) jobSecrets.set(job.id, values);
  linkThreadFiles(job);
}

/** The job ended: its secrets are not kept any longer. */
export function dropJobSecrets(jobId: string): void {
  jobSecrets.delete(jobId);
  rmSync(keptDir(jobId), { recursive: true, force: true });
}

export interface JobRedaction {
  redact: (text: string) => string;
  /**
   * The redacted text of `bytes` after its first `skip`, which starts after a
   * value that `skip` would cut: half a value is not found any more.
   */
  redactAfter: (bytes: Buffer, skip: number) => string;
  /** The most bytes a value has: what to read before a cut. */
  longest: number;
}

/** Move `at` past any of `values` that covers it. */
function pastValues(text: string, at: number, values: readonly string[]): number {
  let cut = at;
  for (const value of values) {
    const found = text.indexOf(value, Math.max(0, cut - value.length + 1));
    if (found !== -1 && found < cut) cut = found + value.length;
  }
  return cut;
}

export function jobRedaction(job: JobOwner): JobRedaction {
  const live = threadDir(job);
  const secrets = [
    ...(jobSecrets.get(job.id) ?? []),
    ...(runSecrets.get(job.threadId) ?? []),
    ...secretValuesIn(keptDir(job.id)),
    ...(live ? secretValuesIn(live) : []),
  ];
  const redact = createSecretRedactor(secrets);
  const values = secrets.flatMap(({ value }) => (value ? [value] : []));
  return {
    redact,
    longest: Math.max(0, ...values.map((value) => Buffer.byteLength(value))),
    redactAfter: (bytes, skip) => {
      const text = bytes.toString('utf8');
      const at = bytes.subarray(0, skip).toString('utf8').length;
      return redact(text.slice(pastValues(text, at, values)));
    },
  };
}
