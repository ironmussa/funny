/**
 * Browser session downloads (openspec `browser-downloads`): the per-user
 * downloads folder both hosts save into, the safe final name of a file, and
 * the records of one session's downloads with the agent's "reported" cursor.
 */
import { existsSync, renameSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

import { DATA_DIR } from '../../lib/data-dir.js';
import { userProfileKey } from '../browser-automation/embedded-browser-host.js';

export type DownloadOutcome = 'in-progress' | 'completed' | 'canceled' | 'failed';

export interface DownloadRecord {
  /** The browser's download guid. */
  id: string;
  /** The suggested file name, made safe. */
  name: string;
  /** The page URL the download came from. */
  url: string;
  /** The saved file on the runner, once completed. */
  path: string | null;
  bytes: number;
  outcome: DownloadOutcome;
  reason?: string;
  startedAt: number;
  endedAt?: number;
}

/** How many downloads one session remembers (newest first). */
export const MAX_DOWNLOAD_RECORDS = 50;
/** Bytes one session may download; past it, downloads are canceled. */
export const DOWNLOAD_BYTE_CAP = 1024 * 1024 * 1024;

/** The downloads folder of one funny user on this runner. */
export function downloadsDirFor(userId: string, dataDir: string = DATA_DIR): string {
  return join(dataDir, 'browser-downloads', userProfileKey(userId));
}

const RESERVED_NAMES = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/** A suggested file name reduced to a safe base name (no separators, no reserved names). */
export function safeDownloadName(suggested: string): string {
  const base = basename(suggested.replaceAll('\\', '/'))
    // eslint-disable-next-line no-control-regex -- control characters are not valid in file names
    .replace(/[\u0000-\u001f<>:"|?*]/g, '_')
    .trim();
  if (!base || base === '.' || base === '..' || RESERVED_NAMES.test(base)) return 'download';
  return base.slice(0, 200);
}

/** `dir/name`, or `dir/name (n).ext` when that name is taken. */
export function uniqueDownloadPath(
  dir: string,
  name: string,
  exists: (path: string) => boolean = existsSync,
): string {
  const ext = extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  let candidate = join(dir, name);
  for (let n = 1; exists(candidate); n += 1) candidate = join(dir, `${stem} (${n})${ext}`);
  return candidate;
}

/**
 * Give a completed download (saved by the browser under its guid) its own
 * name in the folder. Answers the final path, or null when the file is gone.
 */
export function finalizeDownload(dir: string, guid: string, name: string): string | null {
  const saved = join(dir, guid);
  if (!existsSync(saved)) return null;
  const target = uniqueDownloadPath(dir, name);
  renameSync(saved, target);
  return target;
}

/** Remove all of a user's downloads (clearing the browser profile clears them too). */
export async function clearDownloads(userId: string, dataDir: string = DATA_DIR): Promise<void> {
  await rm(downloadsDirFor(userId, dataDir), { recursive: true, force: true }).catch(() => {});
}

/** Remove the partial file of a download that did not complete. */
export function discardDownload(dir: string, guid: string): void {
  rmSync(join(dir, guid), { force: true });
}

/** One session's downloads, newest first, and what the agent has not heard about yet. */
export class DownloadRecords {
  private records: DownloadRecord[] = [];
  /** The outcome last told to the agent, per download. */
  private reported = new Map<string, DownloadOutcome>();

  begin(init: { id: string; name: string; url: string; at?: number }): DownloadRecord {
    const record: DownloadRecord = {
      id: init.id,
      name: safeDownloadName(init.name),
      url: init.url,
      path: null,
      bytes: 0,
      outcome: 'in-progress',
      startedAt: init.at ?? Date.now(),
    };
    this.records = [record, ...this.records.filter((r) => r.id !== init.id)].slice(
      0,
      MAX_DOWNLOAD_RECORDS,
    );
    return record;
  }

  get(id: string): DownloadRecord | undefined {
    return this.records.find((r) => r.id === id);
  }

  /** Update a download; answers it, or undefined when this session does not know it. */
  update(
    id: string,
    patch: Partial<Pick<DownloadRecord, 'bytes' | 'outcome' | 'path' | 'reason'>>,
    at: number = Date.now(),
  ): DownloadRecord | undefined {
    const record = this.get(id);
    if (!record) return undefined;
    Object.assign(record, patch);
    if (patch.outcome && patch.outcome !== 'in-progress') record.endedAt = at;
    return record;
  }

  list(): readonly DownloadRecord[] {
    return this.records;
  }

  /** Bytes downloaded by this session so far. */
  totalBytes(): number {
    return this.records.reduce((sum, r) => sum + r.bytes, 0);
  }

  /** The downloads that started or ended since the agent last heard, oldest first. */
  takeUnreported(): DownloadRecord[] {
    const fresh = this.records.filter((r) => this.reported.get(r.id) !== r.outcome).reverse();
    for (const r of fresh) this.reported.set(r.id, r.outcome);
    return fresh;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The note a browser tool result carries about downloads, or null without any. */
export function downloadNote(records: readonly DownloadRecord[]): string | null {
  if (records.length === 0) return null;
  const lines = records.map((r) => {
    switch (r.outcome) {
      case 'completed':
        return `- ${r.name} (${formatBytes(r.bytes)}) downloaded to ${r.path ?? 'the downloads folder'}`;
      case 'in-progress':
        return `- ${r.name}: still downloading; its outcome comes with your next browser tool call`;
      default:
        return `- ${r.name}: ${r.outcome}${r.reason ? ` (${r.reason})` : ''}`;
    }
  });
  return ['Downloads:', ...lines].join('\n');
}
