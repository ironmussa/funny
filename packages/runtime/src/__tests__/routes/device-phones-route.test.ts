/**
 * Known phones and the agents' requests for one over HTTP (openspec
 * `device-connect-phone`, D7 and D9).
 */
import { beforeEach, expect, mock, test } from 'bun:test';

import { SANDBOX_VARIANT_ENV } from '@funny/shared/sandbox-variant';
import { Hono } from 'hono';
import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import * as adb from '../../services/device-automation/device-adb.js';
import type { DeviceLeases } from '../../services/device-automation/device-leases.js';
import { DeviceLeaseWorld } from '../helpers/device-lease-world.js';

let world: DeviceLeaseWorld;
let leases: DeviceLeases;
let devices: adb.ConnectedDevice[] = [];
const phone = (serial: string, transportId: string): adb.ConnectedDevice => ({
  serial,
  transportId,
  state: 'device',
  model: 'Pixel_8',
  isEmulator: false,
});
const WIFI = '192.168.1.5:41235';

const run = (args: string[]): ResultAsync<string, adb.DeviceToolError> => {
  if (args[0] === 'shell') return okAsync('HW1');
  if (args[0] === 'mdns') return okAsync(`adb-HW1-a1b2c3\t_adb-tls-connect._tcp\t${WIFI}`);
  if (args[0] === 'connect') {
    devices = [phone(WIFI, '8')];
    world.phone(WIFI, 'HW1');
    return okAsync('connected');
  }
  if (args[0] === 'disconnect') {
    devices = [];
    return okAsync('');
  }
  return errAsync({ code: 'command-failed', message: args.join(' ') });
};
mock.module('../../services/device-automation/device-adb.js', () => ({
  ...adb,
  resolveAdbBinary: () => '/sdk/adb',
  resolveEmulatorBinary: () => null,
  listAvds: () => okAsync([]),
  listConnectedDevices: () => okAsync(devices),
  runAdb: run,
}));
mock.module('../../services/device-automation/device-lease-runtime.js', () => ({
  deviceLeases: () => leases,
}));

const { deviceRoutes } = await import('../../routes/device.js');

const app = new Hono();
app.use('*', async (c, next) => {
  c.set('userId' as never, (c.req.header('x-user') ?? 'u-1') as never);
  await next();
});
app.route('/device', deviceRoutes as never);
const call = (method: string, path: string, user = 'u-1') =>
  app.request(`/device/${path}`, { method, headers: { 'x-user': user } });
const status = async () => (await call('GET', 'status')).json();

beforeEach(() => {
  delete process.env[SANDBOX_VARIANT_ENV];
  world = new DeviceLeaseWorld();
  leases = world.leases();
});

test('a phone goes away, comes back without a code to the thread that waits, and is forgotten', async () => {
  devices = [phone('HW1', '1'), phone(WIFI, '2')];
  // One phone by two ways: listed once, by USB.
  expect(await status()).toMatchObject({
    devices: [{ serial: 'HW1' }],
    phones: [{ id: 'HW1', model: 'Pixel_8', connected: true }],
  });
  devices = [];
  expect(await status()).toMatchObject({ devices: [], phones: [{ id: 'HW1', connected: false }] });

  await leases.askForPhone({ userId: 'u-1', threadId: 'A' });
  const back = await call('POST', 'phones/HW1/reconnect');
  expect(await back.json()).toEqual({ state: 'connected', serial: WIFI });
  await world.settle();
  expect(world.wakes).toMatchObject([{ threadId: 'A' }]);

  expect((await call('DELETE', 'phones/HW1')).status).toBe(200);
  expect(await status()).toMatchObject({ devices: [], phones: [] });
  expect((await call('DELETE', 'phones/HW1')).status).toBe(404);
  expect((await call('POST', 'phones/HW1/reconnect')).status).toBe(404);
});

test('the user keeps the helper app on a phone and takes it off', async () => {
  devices = [phone('HW1', '1')];
  world.phone('HW1', 'HW1');
  const put = (id: string, body: unknown) =>
    app.request(`/device/phones/${id}/helper`, { method: 'PUT', body: JSON.stringify(body) });
  expect(await status()).toMatchObject({ phones: [{ id: 'HW1', helper: 'unasked' }] });
  expect((await put('HW1', {})).status).toBe(400);
  expect((await put('other', { keep: true })).status).toBe(404);
  expect(await (await put('HW1', { keep: true })).json()).toEqual({ helper: 'installing' });
  expect((await put('HW1', { keep: false })).status).toBe(200);
  await world.settle();
  expect(world.helpers.size).toBe(0);
  expect(await status()).toMatchObject({ phones: [{ helper: 'declined' }] });

  await put('HW1', { keep: true });
  await world.settle();
  expect((await call('DELETE', 'phones/HW1')).status).toBe(200);
  expect(world.helpers.size).toBe(0);
});

test('only its owner reads and declines a request; for anyone else it does not exist', async () => {
  const asked = await leases.askForPhone({ userId: 'u-1', threadId: 'A' }, 'Try touch');
  const answer = asked._unsafeUnwrap();
  const path = `phone-requests/${answer.kind === 'pending' ? answer.id : ''}`;
  const missing = await call('GET', 'phone-requests/none');
  const foreign = await call('GET', path, 'u-2');
  expect([foreign.status, await foreign.json()]).toEqual([404, await missing.json()]);
  expect((await call('POST', `${path}/decline`, 'u-2')).status).toBe(404);

  expect(await (await call('GET', path)).json()).toMatchObject({
    state: 'pending',
    reason: 'Try touch',
  });
  expect(await (await call('POST', `${path}/decline`)).json()).toMatchObject({ state: 'declined' });
  expect(world.wakes).toHaveLength(1);
});
