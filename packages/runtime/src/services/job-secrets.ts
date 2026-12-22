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
import {
  createSecretRedactor,
  SECRET_REDACTION_MIN_LENGTH,
  type SecretValue,
} from '@funny/shared/project-secrets';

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
  /** Where `bytes` ends in the beginning of a value that may still come; its length otherwise. */
  beforeUnfinished: (bytes: Buffer) => number;
  /** What to write over each value in `bytes`, as long as the value. */
  masks: (bytes: Buffer) => { from: number; mask: Buffer }[];
}

/** What is looked for: a value, and the lines of one with several (as the redactor does). */
function needlesOf(secrets: readonly SecretValue[]): SecretValue[] {
  return secrets
    .flatMap(({ name, value }) => [
      { name, value },
      ...value.split('\n').map((line) => ({ name, value: line.trim() })),
    ])
    .filter(({ value }) => value.length >= SECRET_REDACTION_MIN_LENGTH)
    .sort((a, b) => b.value.length - a.value.length);
}

function startOfUnfinished(bytes: Buffer, values: readonly Buffer[]): number {
  let end = bytes.length;
  for (const value of values) {
    let at = bytes.indexOf(value[0], Math.max(0, bytes.length - value.length + 1));
    while (at !== -1 && at < end) {
      if (bytes.subarray(at).equals(value.subarray(0, bytes.length - at))) end = at;
      at = bytes.indexOf(value[0], at + 1);
    }
  }
  return end;
}

/** `[secret:NAME]` cut or filled to the value's length. */
function maskOf(name: string, length: number): Buffer {
  const mask = Buffer.alloc(length, '*');
  const label = Buffer.from(`[secret:${name}]`);
  if (label.length <= length) label.copy(mask);
  return mask;
}

function masksIn(
  bytes: Buffer,
  needles: readonly { name: string; bytes: Buffer }[],
): { from: number; mask: Buffer }[] {
  const left = Buffer.from(bytes);
  const found: { from: number; mask: Buffer }[] = [];
  for (const needle of needles) {
    let at = left.indexOf(needle.bytes);
    while (at !== -1) {
      const mask = maskOf(needle.name, needle.bytes.length);
      mask.copy(left, at);
      found.push({ from: at, mask });
      at = left.indexOf(needle.bytes, at + mask.length);
    }
  }
  return found;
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
  const needles = needlesOf(secrets);
  const values = needles.map(({ value }) => value);
  const byteNeedles = needles.map(({ name, value }) => ({ name, bytes: Buffer.from(value) }));
  return {
    redact,
    longest: Math.max(0, ...byteNeedles.map(({ bytes }) => bytes.length)),
    beforeUnfinished: (bytes) =>
      startOfUnfinished(
        bytes,
        byteNeedles.map((needle) => needle.bytes),
      ),
    masks: (bytes) => masksIn(bytes, byteNeedles),
    redactAfter: (bytes, skip) => {
      const text = bytes.toString('utf8');
      const at = bytes.subarray(0, skip).toString('utf8').length;
      return redact(text.slice(pastValues(text, at, values)));
    },
  };
}
