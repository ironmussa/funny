/**
 * The `uiState` tRPC procedures: the interface state that follows a user
 * between browsers. A user reads and writes only their own keys, only listed
 * keys are accepted, and a key written by one browser survives another
 * browser's patch of a different key.
 */
import { mockCoreGitRepoChecks } from '../helpers/module-mocks.js';

process.env.RUNNER_AUTH_SECRET = 'test-secret';

mockCoreGitRepoChecks();

import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { MAX_UI_STATE_KEYS } from '@funny/shared/contracts/ui-state';
import { sql } from 'drizzle-orm';

import { createTestApp, type TestApp } from '../helpers/test-app.js';

const headersFor = (userId: string) => ({
  'X-Test-User-Id': userId,
  'Content-Type': 'application/json',
});

describe('ui state over tRPC', () => {
  let t: TestApp;

  const get = async (userId: string) => {
    const res = await t.app.request('/api/trpc/uiState.get', { headers: headersFor(userId) });
    return { status: res.status, body: await res.json() };
  };

  const patch = async (userId: string, input: unknown) => {
    const res = await t.app.request('/api/trpc/uiState.patch', {
      method: 'POST',
      headers: headersFor(userId),
      body: JSON.stringify(input),
    });
    return { status: res.status, body: await res.json() };
  };

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(() => {
    t.cleanup();
    t.db.run(sql`DELETE FROM user_ui_state`);
  });

  test('a user with nothing stored gets no entries', async () => {
    const res = await get('alice');
    expect(res.status).toBe(200);
    expect(res.body.result.data).toEqual({ entries: {} });
  });

  test('patch writes, overwrites and removes keys', async () => {
    const layout = JSON.stringify({ grid: {}, panels: {} });
    expect(
      (
        await patch('alice', {
          set: { 'funny:grid-cols:v1': '3', 'dockview.layout.v9': layout, sidebar_state: 'false' },
        })
      ).status,
    ).toBe(200);
    await patch('alice', { set: { 'funny:grid-cols:v1': '4' }, remove: ['sidebar_state'] });

    expect((await get('alice')).body.result.data.entries).toEqual({
      'funny:grid-cols:v1': '4',
      'dockview.layout.v9': layout,
    });
  });

  test('patches of different keys from two browsers both survive', async () => {
    await patch('alice', { set: { 'funny:grid-cols:v1': '3' } });
    await patch('alice', { set: { sidebar_width: '300' } });
    expect((await get('alice')).body.result.data.entries).toEqual({
      'funny:grid-cols:v1': '3',
      sidebar_width: '300',
    });
  });

  test('a user sees only their own state', async () => {
    await patch('alice', { set: { 'funny:grid-cols:v1': '3' } });
    await patch('bob', { set: { 'funny:grid-cols:v1': '1' } });
    expect((await get('alice')).body.result.data.entries).toEqual({ 'funny:grid-cols:v1': '3' });
    expect((await get('bob')).body.result.data.entries).toEqual({ 'funny:grid-cols:v1': '1' });
  });

  test('keys that are not synced and malformed patches are 400', async () => {
    for (const input of [
      { set: { 'funny:contextUsage:abc': '{}' } },
      { set: { funny_last_route: '/x' } },
      { remove: ['funny-terminal-store'] },
      { set: { sidebar_width: 300 } },
      { set: { sidebar_width: '300' }, remove: ['sidebar_width'] },
      { set: {}, extra: true },
    ]) {
      expect((await patch('alice', input)).status).toBe(400);
    }
    expect((await get('alice')).body.result.data.entries).toEqual({});
  });

  test('a patch that would store more than the limit is refused whole', async () => {
    const set = Object.fromEntries(
      Array.from({ length: MAX_UI_STATE_KEYS }, (_, i) => [`dockview.k${i}`, '1']),
    );
    expect((await patch('alice', { set })).status).toBe(200);
    expect((await patch('alice', { set: { sidebar_width: '300' } })).status).toBe(400);
    // Replacing a key that is already stored does not grow the count.
    expect((await patch('alice', { set: { 'dockview.k0': '2' } })).status).toBe(200);
    // Removing one makes room.
    expect(
      (await patch('alice', { set: { sidebar_width: '300' }, remove: ['dockview.k1'] })).status,
    ).toBe(200);
  });
});
