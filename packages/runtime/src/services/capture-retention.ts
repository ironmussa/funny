/**
 * @domain subdomain: Shared Kernel
 * @domain subdomain-type: generic
 * @domain type: app-service
 * @domain layer: infrastructure
 *
 * Machine-wide retention of browser captures (openspec `storage-cleanup`):
 * the files agents write to their previewable assets folder
 * (`<os-tmpdir>/funny-<userId>/`: screenshots, browser recordings) are removed
 * once older than `FUNNY_CAPTURE_RETENTION_DAYS` (default 14, 0 = forever),
 * and the frame folders a crashed recording left behind (`funny-recording-*`)
 * after a day. Runs at startup and hourly. Symbolic links are never followed.
 */
import type { Dirent } from 'fs';
import { lstat, readdir, rm, rmdir } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { captureRetentionDays, downloadRetentionDays } from '@funny/shared/lib/retention';

import { DATA_DIR } from '../lib/data-dir.js';
import { log } from '../lib/logger.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** `tmpAssetsDirName` (thread-context.ts): `funny-<userId>`. */
const ASSETS_DIR_RE = /^funny-[A-Za-z0-9_-]{1,128}$/;
const RECORDING_DIR_RE = /^funny-recording-/;
const STALE_RECORDING_MS = DAY_MS;

export interface RetentionOutcome {
  filesRemoved: number;
  dirsRemoved: number;
}

async function entries(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Removes the files under `dir` last changed before `cutoff`, then the folders left empty. */
async function pruneOlder(
  dir: string,
  cutoff: number,
  outcome: RetentionOutcome,
): Promise<boolean> {
  let empty = true;
  for (const entry of await entries(dir)) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      empty = false;
      continue;
    }
    if (entry.isDirectory()) {
      if (await pruneOlder(path, cutoff, outcome)) {
        await rmdir(path)
          .then(() => outcome.dirsRemoved++)
          .catch(() => {
            empty = false;
          });
      } else {
        empty = false;
      }
      continue;
    }
    const info = await lstat(path).catch(() => null);
    if (!info || info.mtimeMs >= cutoff) {
      empty = false;
      continue;
    }
    await rm(path, { force: true })
      .then(() => outcome.filesRemoved++)
      .catch(() => {
        empty = false;
      });
  }
  return empty;
}

export async function sweepCaptures(
  options: { root?: string; now?: number; retentionDays?: number } = {},
): Promise<RetentionOutcome> {
  const root = options.root ?? tmpdir();
  const now = options.now ?? Date.now();
  const days = options.retentionDays ?? captureRetentionDays();
  const outcome: RetentionOutcome = { filesRemoved: 0, dirsRemoved: 0 };

  for (const entry of await entries(root)) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name);
    if (RECORDING_DIR_RE.test(entry.name)) {
      const info = await lstat(path).catch(() => null);
      if (info && now - info.mtimeMs >= STALE_RECORDING_MS) {
        await rm(path, { recursive: true, force: true })
          .then(() => outcome.dirsRemoved++)
          .catch(() => {});
      }
      continue;
    }
    // The assets folder itself stays: agents are told its path.
    if (days > 0 && ASSETS_DIR_RE.test(entry.name)) {
      await pruneOlder(path, now - days * DAY_MS, outcome);
    }
  }
  return outcome;
}

/**
 * Browser session downloads (openspec `browser-downloads`): files in each
 * user's downloads folder older than `FUNNY_DOWNLOAD_RETENTION_DAYS` (default
 * 7, 0 = forever). The user folders themselves stay.
 */
export async function sweepDownloads(
  options: { root?: string; now?: number; retentionDays?: number } = {},
): Promise<RetentionOutcome> {
  const root = options.root ?? join(DATA_DIR, 'browser-downloads');
  const now = options.now ?? Date.now();
  const days = options.retentionDays ?? downloadRetentionDays();
  const outcome: RetentionOutcome = { filesRemoved: 0, dirsRemoved: 0 };
  if (days === 0) return outcome;
  for (const entry of await entries(root)) {
    if (entry.isDirectory()) await pruneOlder(join(root, entry.name), now - days * DAY_MS, outcome);
  }
  return outcome;
}

let timer: ReturnType<typeof setInterval> | null = null;

function sweepAndLog(): void {
  void sweepDownloads()
    .then((outcome) => {
      if (outcome.filesRemoved + outcome.dirsRemoved === 0) return;
      log.info('Removed expired browser downloads', { namespace: 'capture-retention', ...outcome });
    })
    .catch((error) =>
      log.warn('Download retention sweep failed', {
        namespace: 'capture-retention',
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  void sweepCaptures()
    .then((outcome) => {
      if (outcome.filesRemoved + outcome.dirsRemoved === 0) return;
      log.info('Removed expired captures', { namespace: 'capture-retention', ...outcome });
    })
    .catch((error) =>
      log.warn('Capture retention sweep failed', {
        namespace: 'capture-retention',
        error: error instanceof Error ? error.message : String(error),
      }),
    );
}

export function startCaptureRetention(): void {
  if (timer) return;
  sweepAndLog();
  timer = setInterval(sweepAndLog, HOUR_MS);
  timer.unref?.();
}
