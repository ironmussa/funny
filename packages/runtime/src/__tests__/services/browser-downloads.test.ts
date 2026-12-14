import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DownloadRecords,
  MAX_DOWNLOAD_RECORDS,
  discardDownload,
  downloadNote,
  downloadsDirFor,
  finalizeDownload,
  safeDownloadName,
  uniqueDownloadPath,
} from '../../services/browser-session/downloads.js';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'funny-downloads-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('downloads folder', () => {
  test('two users get two folders, neither naming the raw user id', () => {
    const a = downloadsDirFor('user-a', '/data');
    const b = downloadsDirFor('user-b', '/data');
    expect(a).not.toBe(b);
    expect(a.startsWith('/data/browser-downloads/')).toBe(true);
    expect(a).not.toContain('user-a');
  });

  test('a suggested name is reduced to a safe base name', () => {
    expect(safeDownloadName('../../etc/passwd')).toBe('passwd');
    expect(safeDownloadName('C:\\Users\\x\\report.csv')).toBe('report.csv');
    expect(safeDownloadName('a<b>:c.txt')).toBe('a_b__c.txt');
    expect(safeDownloadName('..')).toBe('download');
    expect(safeDownloadName('CON.txt')).toBe('download');
    expect(safeDownloadName('')).toBe('download');
  });

  test('a taken name gets a number before its extension', () => {
    const taken = new Set(['/d/report.csv', '/d/report (1).csv']);
    expect(uniqueDownloadPath('/d', 'report.csv', (p) => taken.has(p))).toBe('/d/report (2).csv');
    expect(uniqueDownloadPath('/d', 'notes', () => false)).toBe('/d/notes');
  });

  test('a completed download is renamed from its guid, a canceled one removed', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'guid-1'), 'a,b');
    writeFileSync(join(dir, 'report.csv'), 'older');
    expect(finalizeDownload(dir, 'guid-1', 'report.csv')).toBe(join(dir, 'report (1).csv'));
    expect(existsSync(join(dir, 'guid-1'))).toBe(false);

    writeFileSync(join(dir, 'guid-2'), 'partial');
    discardDownload(dir, 'guid-2');
    expect(existsSync(join(dir, 'guid-2'))).toBe(false);
    expect(finalizeDownload(dir, 'guid-gone', 'x')).toBeNull();
  });
});

describe('DownloadRecords', () => {
  test('a download goes from in progress to completed, newest first', () => {
    const records = new DownloadRecords();
    records.begin({ id: 'g1', name: 'a.csv', url: 'https://x.test', at: 1 });
    records.begin({ id: 'g2', name: 'b.csv', url: 'https://x.test', at: 2 });
    records.update('g1', { outcome: 'completed', bytes: 12288, path: '/d/a.csv' }, 3);
    expect(records.list().map((r) => r.id)).toEqual(['g2', 'g1']);
    expect(records.get('g1')).toMatchObject({ outcome: 'completed', bytes: 12288, endedAt: 3 });
    expect(records.totalBytes()).toBe(12288);
    expect(records.update('unknown', { outcome: 'canceled' })).toBeUndefined();
  });

  test('keeps the last records only', () => {
    const records = new DownloadRecords();
    for (let i = 0; i < MAX_DOWNLOAD_RECORDS + 5; i += 1) {
      records.begin({ id: `g${i}`, name: 'f', url: 'u' });
    }
    expect(records.list()).toHaveLength(MAX_DOWNLOAD_RECORDS);
    expect(records.get('g0')).toBeUndefined();
  });

  test('the agent hears each download once per outcome, oldest first', () => {
    const records = new DownloadRecords();
    records.begin({ id: 'g1', name: 'slow.zip', url: 'u' });
    records.begin({ id: 'g2', name: 'fast.csv', url: 'u' });
    records.update('g2', { outcome: 'completed', bytes: 10, path: '/d/fast.csv' });

    expect(records.takeUnreported().map((r) => [r.id, r.outcome])).toEqual([
      ['g1', 'in-progress'],
      ['g2', 'completed'],
    ]);
    expect(records.takeUnreported()).toEqual([]);

    records.update('g1', { outcome: 'completed', bytes: 20, path: '/d/slow.zip' });
    expect(records.takeUnreported().map((r) => [r.id, r.outcome])).toEqual([['g1', 'completed']]);
  });
});

describe('downloadNote', () => {
  test('names each download, its size and where it is, or that it is still running', () => {
    const note = downloadNote([
      {
        id: 'a',
        name: 'a.csv',
        url: 'u',
        path: '/d/a.csv',
        bytes: 2048,
        outcome: 'completed',
        startedAt: 0,
      },
      {
        id: 'b',
        name: 'b.zip',
        url: 'u',
        path: null,
        bytes: 0,
        outcome: 'in-progress',
        startedAt: 0,
      },
      {
        id: 'c',
        name: 'c.bin',
        url: 'u',
        path: null,
        bytes: 0,
        outcome: 'canceled',
        reason: 'over the limit',
        startedAt: 0,
      },
    ]);
    expect(note).toContain('a.csv (2.0 KB) downloaded to /d/a.csv');
    expect(note).toContain('b.zip: still downloading');
    expect(note).toContain('c.bin: canceled (over the limit)');
    expect(downloadNote([])).toBeNull();
  });
});
