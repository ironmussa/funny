/**
 * The Device panel and the reservations (openspec `device-emulator-queue`): the
 * status names who holds and who waits, the user can end both, and the panel
 * itself acts on any device.
 */
import { afterEach, beforeEach, expect, mock, test, vi } from 'bun:test';

import type { JsonObject } from '@funny/shared/json';
import { SANDBOX_VARIANT_ENV } from '@funny/shared/sandbox-variant';
import { Hono } from 'hono';
import { okAsync } from 'neverthrow';

import * as adb from '../../services/device-automation/device-adb.js';
import * as engine from '../../services/device-automation/device-engine.js';
import type { DeviceLeases } from '../../services/device-automation/device-leases.js';
import { DeviceLeaseWorld } from '../helpers/device-lease-world.js';

let world: DeviceLeaseWorld;
let leases: DeviceLeases;
const touched = vi.fn((_serial: string) => okAsync(undefined));
const pinched = vi.fn((_serial: string, _gesture: engine.TwoFingerGesture) => okAsync(undefined));
const spawned = vi.fn((_avd: string) => okAsync({ pid: 7 }));
const stopped = vi.fn((serial: string) => world.deps().stop(serial));

mock.module('../../services/device-automation/device-adb.js', () => ({
  ...adb,
  resolveAdbBinary: () => '/sdk/adb',
  resolveEmulatorBinary: () => '/sdk/emulator',
  listAvds: () => okAsync(['Pixel']),
  listConnectedDevices: () => okAsync(world.connected()),
  stopEmulatorDevice: stopped,
  spawnEmulatorAvd: spawned,
}));
mock.module('../../services/device-automation/device-lease-runtime.js', () => ({
  deviceLeases: () => leases,
}));
mock.module('../../services/device-automation/device-touch.js', () => ({
  deviceTouch: { apply: touched },
}));

mock.module('../../services/device-automation/device-engine.js', () => ({
  ...engine,
  deviceEngine: () => ({ gesture: pinched }),
}));

const { deviceRoutes } = await import('../../routes/device.js');

const variant = process.env[SANDBOX_VARIANT_ENV];
const app = new Hono();
app.use('*', async (c, next) => {
  c.set('userId' as never, 'u1' as never);
  await next();
});
app.route('/device', deviceRoutes as never);

const status = async () => (await app.request('/device/status')).json();
const post = (path: string, body: JsonObject) =>
  app.request(`/device/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const start = (threadId: string) => leases.start({ threadId, userId: 'u1', avd: 'Pixel' }, 0);

/** Thread A holds the only place and B waits. */
beforeEach(async () => {
  delete process.env[SANDBOX_VARIANT_ENV];
  touched.mockClear();
  stopped.mockClear();
  world = new DeviceLeaseWorld();
  leases = world.leases();
  // It answers once the clock moved.
  void start('A');
  await world.advance(60_000);
  await start('B');
  world.wakes = [];
});

afterEach(() => {
  leases.close();
  if (variant === undefined) delete process.env[SANDBOX_VARIANT_ENV];
  else process.env[SANDBOX_VARIANT_ENV] = variant;
});

test('the status names the holder, the line and the limit', async () => {
  expect((await status()).reservations).toMatchObject({
    limit: 1,
    running: 1,
    leases: [{ serial: 'emulator-5554', state: 'ready', threadId: 'A', title: 'Title of A' }],
    line: [{ threadId: 'B', title: 'Title of B', avd: 'Pixel' }],
  });
});

test('an Android sandbox has no reservations', async () => {
  process.env[SANDBOX_VARIANT_ENV] = 'android';
  expect((await status()).reservations).toBeNull();
});

test('the user releases a device: the next thread gets its own', async () => {
  expect((await post('release', { serial: 'emulator-5554' })).status).toBe(200);
  await world.advance(60_000);
  expect((await status()).reservations).toMatchObject({ leases: [{ threadId: 'B' }], line: [] });
  expect((await post('release', { serial: 'emulator-5580' })).status).toBe(400);
  expect((await post('release', {})).status).toBe(400);
});

test('the user takes a thread out of the line, and it is told', async () => {
  expect((await post('leave-line', { threadId: 'B' })).status).toBe(200);
  expect((await status()).reservations.line).toEqual([]);
  expect(world.wakes).toMatchObject([{ threadId: 'B' }]);
  expect((await post('leave-line', { threadId: 'B' })).status).toBe(400);
});

test('the panel acts on a device a thread holds', async () => {
  const ops = [{ kind: 'down', points: [{ x: 1, y: 1 }] }];
  const response = await post('touch', { serial: 'emulator-5554', ops });
  expect(response.status).toBe(200);
  expect(touched).toHaveBeenCalledTimes(1);
});

test('the user zooms on a phone nobody reserved', async () => {
  world.phone('R1', 'HW1');
  const response = await post('input', { serial: 'R1', action: 'pinch', scale: 1.6 });
  expect(response.status).toBe(200);
  expect(pinched).toHaveBeenCalledWith('R1', { kind: 'pinch', scale: 1.6 });
  expect(world.saved.helperDevices).toEqual(['HW1']);
  expect((await post('input', { serial: 'R1', action: 'pinch', scale: 0 })).status).toBe(400);
  expect(pinched).toHaveBeenCalledTimes(1);
});

test('the user’s start of an AVD that agents run copies of says who has it', async () => {
  const refused = await post('start', { avd: 'Pixel' });
  expect(refused.status).toBe(400);
  expect((await refused.json()).error).toContain('Title of A');
  expect(spawned).not.toHaveBeenCalled();
  expect((await post('start', { avd: 'Tablet' })).status).toBe(200);
});

test('stopping a held emulator from the panel is not reported as a crash', async () => {
  expect((await post('stop', { serial: 'emulator-5554' })).status).toBe(200);
  await world.settle();
  const next = await leases.use({ threadId: 'A', userId: 'u1' });
  expect(next._unsafeUnwrapErr().message).toContain('The user released');
});

test('an emulator the user started is freed and stopped by the panel’s stop', async () => {
  world.userEmulator('emulator-5570', 'Pixel');
  await leases.use({ threadId: 'C', userId: 'u1' }, 'emulator-5570');
  expect((await post('stop', { serial: 'emulator-5570' })).status).toBe(200);
  expect(stopped).toHaveBeenCalledWith('emulator-5570');
});
