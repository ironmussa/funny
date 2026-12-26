/**
 * `POST /api/desktop/stream`: the owner's Preferences decide on their own
 * computer; in a sandbox with a desktop the whole screen streams, named by its thread.
 */
import { afterEach, beforeEach, expect, mock, test, vi } from 'bun:test';

import type { JsonObject } from '@funny/shared/json';
import { SANDBOX_VARIANT_ENV } from '@funny/shared/sandbox-variant';
import { Hono } from 'hono';

const getProfile = vi.fn();
const start = vi.fn(() => ({ state: 'starting' }));
const stop = vi.fn();
mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({ profile: { getProfile } }),
}));
mock.module('../../services/desktop-automation/desktop-stream.js', () => ({
  desktopStream: { start, stop },
}));

import { desktopRoutes } from '../../routes/desktop.js';

const variant = process.env[SANDBOX_VARIANT_ENV];
const app = new Hono();
app.use('*', async (c, next) => {
  c.set('userId' as never, 'u1' as never);
  await next();
});
app.route('/desktop', desktopRoutes as never);

const post = async (body: JsonObject) => {
  const response = await app.request('/desktop/stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return response.json();
};

beforeEach(() => {
  delete process.env[SANDBOX_VARIANT_ENV];
  getProfile.mockReset();
  getProfile.mockResolvedValue({ desktopToolsEnabled: false });
  start.mockClear();
  stop.mockClear();
});

afterEach(() => {
  if (variant === undefined) delete process.env[SANDBOX_VARIANT_ENV];
  else process.env[SANDBOX_VARIANT_ENV] = variant;
});

test('on the user’s computer the preferences decide', async () => {
  expect(await post({ action: 'start' })).toMatchObject({ state: 'unavailable' });
  expect(start).not.toHaveBeenCalled();
  getProfile.mockResolvedValue({ desktopToolsEnabled: true });
  expect(await post({ action: 'start', source: 'window', app: 'gedit' })).toEqual({
    state: 'starting',
  });
  expect(start).toHaveBeenCalledWith(
    'u1',
    expect.objectContaining({ source: 'window', app: 'gedit' }),
  );
});

test('a sandbox with a desktop streams its whole screen under its thread', async () => {
  process.env[SANDBOX_VARIANT_ENV] = 'desktop';
  await post({ action: 'start', threadId: 't1', source: 'window', quality: 'saver' });
  expect(getProfile).not.toHaveBeenCalled();
  expect(start.mock.calls).toEqual([
    ['u1', { video: undefined, quality: 'saver', threadId: 't1' }],
  ] as never);
});

test('another sandbox asks the preferences, as before', async () => {
  process.env[SANDBOX_VARIANT_ENV] = 'base';
  expect(await post({ action: 'start', threadId: 't1' })).toMatchObject({ state: 'unavailable' });
});
