import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';

const listThreadsWithSessions = vi.fn((_userId: string): string[] => []);
const heartbeat = vi.fn((_userId: string, _sessionId: string) => {});
const getOwned = vi.fn((_userId: string, _sessionId: string): unknown => null);
mock.module('../../services/browser-session-manager.js', () => ({
  browserSessionManager: { listThreadsWithSessions, heartbeat, getOwned },
}));

const { browserSessionRoutes } = await import('../../routes/browser-session.js');
import { DownloadRecords } from '../../services/browser-session/downloads.js';
import type { HonoEnv } from '../../types/hono-env.js';

function appAs(userId: string) {
  const app = new Hono<HonoEnv>();
  app.use('*', async (c, next) => {
    c.set('userId', userId);
    await next();
  });
  app.route('/api/browser-session', browserSessionRoutes);
  return app;
}

describe('GET /api/browser-session/threads', () => {
  beforeEach(() => listThreadsWithSessions.mockReset());

  test("lists the caller's threads that hold a live browser session", async () => {
    listThreadsWithSessions.mockReturnValue(['t1', 't2']);
    const res = await appAs('user-1').request('/api/browser-session/threads');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ threadIds: ['t1', 't2'] });
    expect(listThreadsWithSessions).toHaveBeenCalledWith('user-1');
  });
});

describe('POST /api/browser-session/command', () => {
  beforeEach(() => heartbeat.mockReset());

  const command = (body: { type: string; data?: string | number | null | { sessionId: string } }) =>
    appAs('user-1').request('/api/browser-session/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  test('hands an object payload to its command', async () => {
    const res = await command({ type: 'browser-session:heartbeat', data: { sessionId: 's1' } });
    expect(res.status).toBe(202);
    expect(heartbeat).toHaveBeenCalledWith('user-1', 's1');
  });

  test('refuses a command whose payload is not an object', async () => {
    for (const data of [undefined, null, 'heartbeat', 42]) {
      const res = await command({ type: 'browser-session:heartbeat', data });
      expect(res.status).toBe(400);
    }
    expect(heartbeat).not.toHaveBeenCalled();
  });
});

describe('GET /api/browser-session/:sessionId/downloads/:downloadId', () => {
  const dir = mkdtempSync(join(tmpdir(), 'funny-dl-route-'));
  const saved = join(dir, 'report.csv');
  writeFileSync(saved, 'a,b\n');
  const records = new DownloadRecords();
  records.begin({ id: 'g1', name: 'report.csv', url: 'u' });
  records.update('g1', { outcome: 'completed', bytes: 4, path: saved });
  records.begin({ id: 'g2', name: 'slow.zip', url: 'u' });

  beforeEach(() => {
    getOwned.mockReset();
    getOwned.mockImplementation((userId, sessionId) =>
      userId === 'user-1' && sessionId === 's1' ? { downloads: records } : null,
    );
  });

  test("serves a completed download of the caller's own session as an attachment", async () => {
    const res = await appAs('user-1').request('/api/browser-session/s1/downloads/g1');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain(
      "attachment; filename*=UTF-8''report.csv",
    );
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(await res.text()).toBe('a,b\n');
  });

  test('another user, an unknown id or a download still running answer 404', async () => {
    for (const [user, path] of [
      ['user-2', '/api/browser-session/s1/downloads/g1'],
      ['user-1', '/api/browser-session/s1/downloads/nope'],
      ['user-1', '/api/browser-session/s1/downloads/g2'],
      ['user-1', '/api/browser-session/s9/downloads/g1'],
    ] as const) {
      expect((await appAs(user).request(path)).status).toBe(404);
    }
  });
});
