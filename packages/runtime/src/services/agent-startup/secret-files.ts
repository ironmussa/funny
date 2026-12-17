/**
 * Secret files (openspec agent-secret-requests, delivery `file`): before an
 * agent start, the runner takes the thread's answered `file` requests from
 * the server (each value once) and writes them to
 * `~/.funny/secret-files/<userId>/<threadId>/<requestId>`, readable only by
 * the runner's user, outside every checkout. The agent finds the directory
 * through `FUNNY_SECRET_FILES_DIR`. Beside each value the runner keeps
 * `<requestId>.name` (the secret's name, never the value), so every later start
 * lists the live files by name in the system prompt. Files are removed after
 * 24 hours by the sweep, and with the thread's workspace.
 *
 * On Windows `chmod` does not restrict reads; the directory lives in the
 * user's profile, whose ACL already admits only the user (and SYSTEM and
 * administrators).
 */

import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { scheduleRepeating } from '@funny/shared/async';
import { SECRET_FILE_TTL_MS } from '@funny/shared/contracts/secret-requests';
import type { SecretValue } from '@funny/shared/project-secrets';
import type { SecretFileValue } from '@funny/shared/runner-data-operations';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { isObject, isString } from '../../lib/value-guards.js';
import { OLD_SERVER_REFUSAL, noteSecretRequestsSupport } from './secret-requests-support.js';

const SAFE_PATH_SEGMENT = /^[A-Za-z0-9_-]+$/;

/** The suffix of the file beside a value that keeps the secret's name. */
const NAME_SUFFIX = '.name';

const entries = (path: string) => readdir(path).catch((): string[] => []);

/** The root of every user's secret files on this runner. */
function secretFilesRoot(home: string = homedir()): string {
  return join(home, '.funny', 'secret-files');
}

/** The directory of one thread's secret files; ids are checked so none can leave the root. */
export function secretFilesDirFor(userId: string, threadId: string, home?: string): string {
  if (!SAFE_PATH_SEGMENT.test(userId) || !SAFE_PATH_SEGMENT.test(threadId)) {
    throw new Error('secretFilesDirFor: id failed shape check');
  }
  return join(secretFilesRoot(home), userId, threadId);
}

/** What the server answers to `data:secret_files_take`, before each file is checked. */
export interface SecretFilesReply {
  files?: readonly unknown[];
}

export type FetchSecretFiles = (threadId: string) => Promise<SecretFilesReply | null>;

const defaultFetch: FetchSecretFiles = async (threadId) => {
  const { sendRemoteData } = await import('../remote-data-channel.js');
  const reply = await sendRemoteData('data:secret_files_take', { threadId });
  return isObject(reply) && 'files' in reply && Array.isArray(reply.files)
    ? { files: reply.files }
    : null;
};

function isSecretFile(value: unknown): value is SecretFileValue {
  return (
    isObject(value) &&
    'requestId' in value &&
    'name' in value &&
    'value' in value &&
    isString(value.requestId) &&
    SAFE_PATH_SEGMENT.test(value.requestId) &&
    isString(value.name) &&
    isString(value.value)
  );
}

/** A live secret file as the system prompt lists it: never its value. */
export interface SecretFileEntry {
  requestId: string;
  /** The secret's name, or null for a file written before names were kept. */
  name: string | null;
  /** When the sweep removes it (ISO). */
  expiresAt: string;
}

export interface TakenSecretFiles {
  /** The thread's secret files directory (exported as `FUNNY_SECRET_FILES_DIR`). */
  dir: string;
  /** The values written, for the thread's redaction. */
  values: SecretValue[];
  /** The thread's live files, oldest first, for the system prompt. */
  files: SecretFileEntry[];
}

/**
 * The values of the thread's secret files still on disk, for redaction: a
 * value is taken from the server once, but its file (and what the agent may
 * print of it) lives on for later starts. Named by the name kept beside it,
 * else by request id.
 */
async function filesOnDisk(dir: string): Promise<SecretValue[]> {
  const names = await readdir(dir).catch((): string[] => []);
  const values: SecretValue[] = [];
  for (const name of names) {
    if (!SAFE_PATH_SEGMENT.test(name)) continue;
    const value = await readFile(join(dir, name), 'utf8').catch(() => null);
    if (value) values.push({ name: (await storedName(dir, name)) ?? `file:${name}`, value });
  }
  return values;
}

/** The name kept beside a value, or null when there is none. */
async function storedName(dir: string, requestId: string): Promise<string | null> {
  const name = await readFile(join(dir, `${requestId}${NAME_SUFFIX}`), 'utf8').catch(() => null);
  const trimmed = name?.trim();
  return trimmed ? trimmed : null;
}

/** The thread's secret files not yet expired, oldest first. */
export async function listSecretFiles(
  dir: string,
  now: number = Date.now(),
): Promise<SecretFileEntry[]> {
  const listed: { entry: SecretFileEntry; writtenAt: number }[] = [];
  for (const requestId of await entries(dir)) {
    if (!SAFE_PATH_SEGMENT.test(requestId)) continue;
    const info = await stat(join(dir, requestId)).catch(() => null);
    if (!info?.isFile()) continue;
    const expiresAt = info.mtimeMs + SECRET_FILE_TTL_MS;
    if (expiresAt <= now) continue;
    listed.push({
      entry: {
        requestId,
        name: await storedName(dir, requestId),
        expiresAt: new Date(expiresAt).toISOString(),
      },
      writtenAt: info.mtimeMs,
    });
  }
  return listed.sort((a, b) => a.writtenAt - b.writtenAt).map(({ entry }) => entry);
}

/**
 * Take the thread's answered `file` values and write them. A failure to ask
 * leaves the start going without new ones (the agent reads a missing file):
 * only a value the server handed over and the runner could not write is an
 * error, since the server no longer has it. Answers every value on disk.
 */
export async function takeSecretFiles(
  input: { threadId: string; userId: string; home?: string },
  fetchFiles: FetchSecretFiles = defaultFetch,
): Promise<Result<TakenSecretFiles, string>> {
  const dir = secretFilesDirFor(input.userId, input.threadId, input.home);
  let reply: SecretFilesReply | null = null;
  try {
    reply = await fetchFiles(input.threadId);
    noteSecretRequestsSupport(true);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // An older server: `funny_request_secret` is not listed until it serves them.
    if (message === OLD_SERVER_REFUSAL) noteSecretRequestsSupport(false);
    else {
      log.warn('Could not take the thread secret files', {
        namespace: 'secret-files',
        threadId: input.threadId,
        error: message,
      });
    }
  }
  const files = (reply?.files ?? []).filter(isSecretFile);
  if (files.length > 0) {
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      for (const file of files) {
        await writeFile(join(dir, file.requestId), file.value, { mode: 0o600 });
        await writeFile(join(dir, `${file.requestId}${NAME_SUFFIX}`), file.name, {
          mode: 0o600,
        });
      }
    } catch (error) {
      return err(
        `Could not write the secret file for ${files.map((f) => f.name).join(', ')}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    log.info('Secret files written for agent start', {
      namespace: 'secret-files',
      threadId: input.threadId,
      count: files.length,
    });
  }
  return ok({ dir, values: await filesOnDisk(dir), files: await listSecretFiles(dir) });
}

/** Remove one thread's secret files (its workspace was cleaned up). */
export async function removeThreadSecretFiles(
  userId: string,
  threadId: string,
  home?: string,
): Promise<void> {
  if (!SAFE_PATH_SEGMENT.test(userId) || !SAFE_PATH_SEGMENT.test(threadId)) return;
  await rm(secretFilesDirFor(userId, threadId, home), { recursive: true, force: true });
}

/** Whether the file at `path` outlived a secret file's lifetime. */
async function expired(path: string, now: number): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return !!info && now - info.mtimeMs >= SECRET_FILE_TTL_MS;
}

/** Remove a directory once nothing is left in it. */
async function removeIfEmpty(dir: string): Promise<void> {
  if ((await entries(dir)).length === 0) await rm(dir, { recursive: true, force: true });
}

/** Remove one thread's expired files (with the names kept beside them); how many values went. */
async function sweepThreadDir(dir: string, now: number): Promise<number> {
  let removed = 0;
  const present = await entries(dir);
  for (const name of present) {
    if (name.endsWith(NAME_SUFFIX)) continue;
    const path = join(dir, name);
    if (!(await expired(path, now))) continue;
    await rm(path, { force: true });
    await rm(`${path}${NAME_SUFFIX}`, { force: true });
    removed += 1;
  }
  // A name whose value is gone is removed with it.
  for (const name of present) {
    if (!name.endsWith(NAME_SUFFIX)) continue;
    const value = name.slice(0, -NAME_SUFFIX.length);
    if (!(await stat(join(dir, value)).catch(() => null))) {
      await rm(join(dir, name), { force: true });
    }
  }
  await removeIfEmpty(dir);
  return removed;
}

/** Remove secret files older than their lifetime, and the directories left empty. */
export async function sweepSecretFiles(
  now: number = Date.now(),
  home?: string,
): Promise<{ removed: number }> {
  const root = secretFilesRoot(home);
  let removed = 0;
  for (const userId of await entries(root)) {
    const userDir = join(root, userId);
    for (const threadId of await entries(userDir)) {
      removed += await sweepThreadDir(join(userDir, threadId), now);
    }
    await removeIfEmpty(userDir);
  }
  return { removed };
}

const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/** The running sweep, so a second start replaces it instead of adding one. */
let running: ReturnType<typeof scheduleRepeating> | null = null;

async function sweepAndLog(): Promise<void> {
  const { removed } = await sweepSecretFiles();
  if (removed > 0) {
    log.info('Removed expired secret files', { namespace: 'secret-files', removed });
  }
}

/** Sweep expired secret files now and every hour. Returns the stop. */
export function startSecretFileSweep(): () => void {
  running?.stop();
  void sweepAndLog().catch((error) =>
    log.warn('Secret file sweep failed', { namespace: 'secret-files', error: String(error) }),
  );
  const schedule = scheduleRepeating(sweepAndLog, SWEEP_INTERVAL_MS, {
    unref: true,
    onError: (error) =>
      log.warn('Secret file sweep failed', { namespace: 'secret-files', error: String(error) }),
  });
  running = schedule;
  return () => {
    schedule.stop();
    if (running === schedule) running = null;
  };
}
