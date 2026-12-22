import { afterEach, describe, expect, test, vi } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DownloadRouter,
  downloadEventOf,
} from '../../services/browser-session/download-routing.js';
import { DOWNLOAD_BYTE_CAP } from '../../services/browser-session/downloads.js';
import { buildAgentBrowserSession, buildBrowserSession } from '../helpers/builders-agents.js';

/** A session `id` whose tab is `targetId`, with `background` tabs behind it. */
function sessionOn(id: string, targetId: string, background: string[] = []) {
  return buildBrowserSession({
    sessionId: id,
    backend: {
      session: buildAgentBrowserSession({ sessionId: id, targetId, backgroundTargets: background }),
    },
  });
}

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function setup(sessions = [sessionOn('s1', 'T1')]) {
  const dir = mkdtempSync(join(tmpdir(), 'funny-dl-routing-'));
  dirs.push(dir);
  const changes: Array<[string, string, string]> = [];
  const cancel = vi.fn();
  const router = new DownloadRouter({
    sessionsOf: () => sessions,
    dirOf: () => dir,
    cancel,
    onChange: (session, record) => changes.push([session.sessionId, record.id, record.outcome]),
  });
  return { dir, router, changes, cancel, sessions };
}

describe('DownloadRouter', () => {
  test('a download goes to the session whose tab started it and is renamed when it completes', () => {
    const a = sessionOn('a', 'TA');
    const b = sessionOn('b', 'TB', ['TB2']);
    const { dir, router, changes } = setup([a, b]);
    router.handle('u1', {
      kind: 'begin',
      guid: 'g1',
      url: 'https://x.test',
      suggestedFilename: 'r.csv',
      frameId: 'TB2',
    });
    writeFileSync(join(dir, 'g1'), 'a,b');
    router.handle('u1', {
      kind: 'progress',
      guid: 'g1',
      receivedBytes: 3,
      totalBytes: 3,
      state: 'completed',
    });

    expect(changes).toEqual([
      ['b', 'g1', 'in-progress'],
      ['b', 'g1', 'completed'],
    ]);
    expect(b.downloads.get('g1')).toMatchObject({ path: join(dir, 'r.csv'), bytes: 3 });
    expect(a.downloads.list()).toEqual([]);
    expect(existsSync(join(dir, 'r.csv'))).toBe(true);
  });

  test('a download of an unknown frame goes to the only session, and to nobody among several', () => {
    const single = setup();
    single.router.handle('u1', {
      kind: 'begin',
      guid: 'g1',
      url: 'u',
      suggestedFilename: 'f',
      frameId: 'SUBFRAME',
    });
    expect(single.sessions[0]!.downloads.get('g1')).toBeDefined();

    const two = setup([sessionOn('a', 'TA'), sessionOn('b', 'TB')]);
    two.router.handle('u1', {
      kind: 'begin',
      guid: 'g1',
      url: 'u',
      suggestedFilename: 'f',
      frameId: 'X',
    });
    expect(two.changes).toEqual([]);
  });

  test('a canceled download leaves no partial file', () => {
    const { dir, router, sessions } = setup();
    router.handle('u1', {
      kind: 'begin',
      guid: 'g1',
      url: 'u',
      suggestedFilename: 'big.iso',
      frameId: 'T1',
    });
    writeFileSync(join(dir, 'g1'), 'partial');
    router.handle('u1', {
      kind: 'progress',
      guid: 'g1',
      receivedBytes: 7,
      totalBytes: 100,
      state: 'canceled',
    });
    expect(sessions[0]!.downloads.get('g1')?.outcome).toBe('canceled');
    expect(existsSync(join(dir, 'g1'))).toBe(false);
  });

  test('a session over its byte cap cancels the download', () => {
    const { router, cancel, sessions } = setup();
    router.handle('u1', {
      kind: 'begin',
      guid: 'g1',
      url: 'u',
      suggestedFilename: 'huge',
      frameId: 'T1',
    });
    router.handle('u1', {
      kind: 'progress',
      guid: 'g1',
      receivedBytes: DOWNLOAD_BYTE_CAP + 1,
      totalBytes: 0,
      state: 'inProgress',
    });
    expect(cancel).toHaveBeenCalledWith('u1', 'g1');
    expect(sessions[0]!.downloads.get('g1')).toMatchObject({
      outcome: 'canceled',
      reason: expect.stringContaining('limit'),
    });
  });
});

describe('a refused download that ends all the same', () => {
  test('is discarded and stays canceled', () => {
    const { dir, router, cancel, changes, sessions } = setup();
    const progress = (receivedBytes: number, state: 'inProgress' | 'completed') =>
      router.handle('u1', { kind: 'progress', guid: 'g1', receivedBytes, totalBytes: 0, state });
    router.handle('u1', {
      kind: 'begin',
      guid: 'g1',
      url: 'u',
      suggestedFilename: 'huge',
      frameId: 'T1',
    });
    writeFileSync(join(dir, 'g1'), 'too much');
    progress(DOWNLOAD_BYTE_CAP + 1, 'inProgress');
    progress(DOWNLOAD_BYTE_CAP + 2, 'inProgress');
    progress(DOWNLOAD_BYTE_CAP + 3, 'completed');

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, 'g1'))).toBe(false);
    expect(existsSync(join(dir, 'huge'))).toBe(false);
    expect(sessions[0]!.downloads.get('g1')).toMatchObject({ outcome: 'canceled', path: null });
    expect(changes.map(([, , outcome]) => outcome)).toEqual(['in-progress', 'canceled']);
  });
});

describe('downloadEventOf', () => {
  test('tells the panel the session, name, size and outcome, never the saved path', () => {
    const event = downloadEventOf(
      { sessionId: 's1', threadId: 't1' },
      {
        id: 'g1',
        name: 'r.csv',
        url: 'u',
        path: '/data/browser-downloads/k/r.csv',
        bytes: 4,
        outcome: 'completed',
        startedAt: 1,
        endedAt: 2,
      },
    );
    expect(event).toEqual({
      type: 'browser-session:download',
      threadId: '',
      data: {
        sessionId: 's1',
        threadId: 't1',
        id: 'g1',
        name: 'r.csv',
        bytes: 4,
        outcome: 'completed',
        startedAt: 1,
        endedAt: 2,
      },
    });
    expect(JSON.stringify(event)).not.toContain('/data/');
  });

  test("a read-only thread's download is canceled as soon as it begins (agent-browser, D7)", () => {
    const readOnly = buildBrowserSession({
      sessionId: 'ro',
      backend: {
        session: buildAgentBrowserSession({
          sessionId: 'ro',
          threadId: 'ro',
          daemon: 'sRO',
          readOnly: true,
          targetId: 'TRO',
        }),
      },
    });
    const { router, changes, cancel } = setup([readOnly]);
    router.handle('u1', {
      kind: 'begin',
      guid: 'g9',
      url: 'https://x.test/a.csv',
      suggestedFilename: 'a.csv',
      frameId: 'TRO',
    });
    expect(cancel).toHaveBeenCalledWith('u1', 'g9');
    expect(readOnly.downloads.get('g9')).toMatchObject({
      outcome: 'canceled',
      reason: 'read-only threads cannot download files',
    });
    expect(changes).toEqual([['ro', 'g9', 'canceled']]);
  });
});
