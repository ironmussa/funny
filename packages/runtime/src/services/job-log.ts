/**
 * @domain subdomain: Jobs
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: infrastructure
 *
 * Reads of a job's logfile, always redacted, and the end of its secrets: the
 * file is read by byte offsets, so a value can lie across two reads, and it
 * outlives the values, so they are written over before they are forgotten.
 */

import { closeSync, constants, existsSync, fstatSync, openSync, readSync, writeSync } from 'fs';

import type { Job, JobLogChunk } from '@funny/shared';

import { dropJobSecrets, jobRedaction, type JobRedaction } from './job-secrets.js';

const MAX_LOG_READ_BYTES = 128 * 1024;
const MASK_READ_BYTES = 1024 * 1024;

function withFile<T>(path: string, flags: number, use: (fd: number, size: number) => T): T {
  const fd = openSync(path, flags);
  try {
    return use(fd, fstatSync(fd).size);
  } finally {
    closeSync(fd);
  }
}

function readBytes(fd: number, from: number, to: number): Buffer {
  const buffer = Buffer.alloc(Math.max(0, to - from));
  return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, from));
}

/** The redacted log between two sizes, its last `maxBytes` when it is longer. */
export function readLogSpan(
  logPath: string,
  span: { from: number; to: number; maxBytes: number },
  redaction: JobRedaction,
): string {
  const { from, to, maxBytes } = span;
  // A log shorter than what was reported was replaced: all of it is new.
  const start = Math.max(from > to ? 0 : from, to - maxBytes);
  if (to <= start) return '';
  const readFrom = Math.max(0, start - redaction.longest);
  try {
    return withFile(logPath, constants.O_RDONLY, (fd) =>
      redaction.redactAfter(readBytes(fd, readFrom, to), start - readFrom),
    );
  } catch {
    return '';
  }
}

type LogRead = Pick<JobLogChunk, 'output' | 'offset' | 'size'>;

/**
 * The redacted log from `offset` on. It ends before a value that is not whole
 * yet, because the read stops there or the command is still printing it: the
 * next read starts at that value.
 */
export function readLogChunk(
  logPath: string,
  offset: number,
  redaction: JobRedaction,
  running: boolean,
): LogRead {
  if (!existsSync(logPath)) return { output: '', offset: 0, size: 0 };
  return withFile(logPath, constants.O_RDONLY, (fd, size) => {
    const start = Math.min(offset, size);
    const readFrom = Math.max(0, start - redaction.longest);
    // Longer than any value, so that a read always moves on.
    const to = Math.min(size, start + Math.max(MAX_LOG_READ_BYTES, 2 * redaction.longest));
    const bytes = readBytes(fd, readFrom, to);
    const skip = start - readFrom;
    const whole = running || to < size ? redaction.beforeUnfinished(bytes) : bytes.length;
    const end = Math.max(skip, whole);
    const output = redaction.redactAfter(bytes.subarray(0, end), skip);
    return { output, offset: readFrom + end, size };
  });
}

/** Write over every secret value in the file, in place: no offset into it moves. */
function maskLog(logPath: string, redaction: JobRedaction): void {
  if (redaction.longest === 0 || !existsSync(logPath)) return;
  // Not through a link: the agent could have put one in the file's place.
  withFile(logPath, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0), (fd, size) => {
    for (let at = 0; at < size; at += MASK_READ_BYTES) {
      const bytes = readBytes(fd, at, Math.min(size, at + MASK_READ_BYTES + redaction.longest));
      for (const { from, mask } of redaction.masks(bytes)) {
        writeSync(fd, mask, 0, mask.length, at + from);
      }
    }
  });
}

/**
 * The job ended: its values are written over in its log, then forgotten.
 * Answers how to do it again for what its processes still printed meanwhile.
 */
export function sealJobLog(job: Pick<Job, 'id' | 'threadId' | 'userId' | 'logPath'>): () => void {
  const redaction = jobRedaction(job);
  const mask = () => maskLog(job.logPath, redaction);
  try {
    mask();
  } finally {
    dropJobSecrets(job.id);
  }
  return mask;
}
