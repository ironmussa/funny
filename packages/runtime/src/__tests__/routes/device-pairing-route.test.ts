/** The pairing routes (openspec `device-connect-phone`, D2, D3 and D10): per user, and no secret out. */
import { afterEach, beforeEach, expect, mock, spyOn, test, vi } from 'bun:test';

import type { JsonObject } from '@funny/shared/json';
import type { PhonePairingOverview, PhonePairingStarted } from '@funny/shared/phone-connect';
import { SANDBOX_VARIANT_ENV } from '@funny/shared/sandbox-variant';
import { Hono } from 'hono';
import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import * as telemetry from '../../lib/telemetry.js';
import * as adb from '../../services/device-automation/device-adb.js';

/** This adb repeats the secret in its error, as a bad day would have it. */
const run = vi.fn(
  (args: string[], options: adb.RunAdbOptions = {}): ResultAsync<string, adb.DeviceToolError> =>
    args[0] === 'mdns'
      ? okAsync(args[1] === 'check' ? 'mdns daemon version [1]' : '')
      : errAsync({ code: 'command-failed', message: `Failed: ${options.secretInput}` }),
);
const metric = vi.fn();
mock.module('../../lib/telemetry.js', () => ({ ...telemetry, metric }));
mock.module('../../services/device-automation/device-adb.js', () => ({
  ...adb,
  resolveAdbBinary: () => '/sdk/adb',
  resolveEmulatorBinary: () => null,
  listAvds: () => okAsync([]),
  listConnectedDevices: () =>
    okAsync(adb.parseAdbDevicesOutput('R58M99999ZZ  unauthorized usb:1-3 transport_id:3')),
  runAdb: run,
}));
const usbFault = vi.fn(async () => false);
mock.module('../../services/device-automation/usb-fault.js', () => ({ usbFault }));
mock.module('../../services/device-automation/device-lease-runtime.js', () => ({
  deviceLeases: () => ({ overview: async () => null }),
}));

const { deviceRoutes } = await import('../../routes/device.js');

const app = new Hono();
app.use('*', async (c, next) => {
  c.set('userId' as never, c.req.header('x-user') as never);
  await next();
});
app.route('/device', deviceRoutes as never);

const call = (method: string, path = '', body?: JsonObject, user: string | null = 'u1') =>
  app.request(`/device/pairing${path}`, {
    method,
    headers: user ? { 'content-type': 'application/json', 'x-user': user } : undefined,
    body: body && JSON.stringify(body),
  });
const read = async (user = 'u1'): Promise<PhonePairingOverview> =>
  (await call('GET', '', undefined, user)).json();
const start = async (body: JsonObject = { method: 'qr' }): Promise<PhonePairingStarted> =>
  (await call('POST', '', body)).json();
const CODE = { method: 'code', address: '192.168.1.5:37123', code: '918273' };

const SANDBOX_ENV = [SANDBOX_VARIANT_ENV, 'FUNNY_LLM_PROXY_TOKEN'];
const before = SANDBOX_ENV.map((name) => process.env[name]);
beforeEach(() => {
  for (const name of SANDBOX_ENV) delete process.env[name];
  run.mockClear();
  metric.mockClear();
});
afterEach(async () => {
  const { pairing } = await read();
  if (pairing) await call('DELETE', `/${pairing.id}`);
  SANDBOX_ENV.forEach((name, i) => {
    if (before[i] === undefined) delete process.env[name];
    else process.env[name] = before[i];
  });
  vi.restoreAllMocks();
});

test('only the start answers the QR code; reading it never does', async () => {
  const { pairing, qr } = await start();
  expect(qr).toStartWith('WIFI:T:ADB;S:');
  const overview = await read();
  expect(overview).toMatchObject({ pairing, discovery: true, phones: [] });
  expect(overview.host).not.toBe('');
  const password = /P:([^;]+)/.exec(qr!)![1];
  expect(JSON.stringify(overview)).not.toContain(password);
  expect(JSON.stringify(overview)).not.toContain('WIFI:');
});

test('says when a USB device cannot be read', async () => {
  expect((await read()).usbUnreadable).toBe(false);
  usbFault.mockResolvedValueOnce(true);
  expect((await read()).usbUnreadable).toBe(true);
});

test('another user gets none, and cannot cancel it', async () => {
  const { pairing } = await start();
  expect((await read('u2')).pairing).toBeNull();
  const refused = await call('DELETE', `/${pairing.id}`, undefined, 'u2');
  const missing = await call('DELETE', '/nothing', undefined, 'u2');
  expect([refused.status, await refused.json()]).toEqual([missing.status, await missing.json()]);
  expect((await read()).pairing?.state).toBe('waiting');
  expect((await call('DELETE', `/${pairing.id}`)).status).toBe(200);
  expect((await read()).pairing?.state).toBe('cancelled');
});

test('nobody signed in gets nothing', async () => {
  expect((await call('GET', '', undefined, null)).status).toBe(401);
  expect((await call('POST', '', { method: 'qr' }, null)).status).toBe(401);
});

test('a failure’s answer and log hold no secret, and it is counted', async () => {
  const lines: string[] = [];
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    spyOn(log, level).mockImplementation(((...args: object[]) => {
      lines.push(JSON.stringify(args));
      return log;
    }) as never);
  }
  await start(CODE);
  let overview = await read();
  for (let i = 0; i < 100 && overview.pairing?.state !== 'failed'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    overview = await read();
  }
  expect(overview.pairing).toMatchObject({ state: 'failed', failure: 'unreachable' });
  expect(lines.length).toBeGreaterThan(0);
  expect(JSON.stringify(overview) + lines.join()).not.toContain(CODE.code);
  expect(lines.join()).not.toContain('192.168.1.5');
  expect(metric).toHaveBeenCalledWith(
    'device.phone.pairing',
    1,
    expect.objectContaining({ attributes: { method: 'code', result: 'failed' } }),
  );
});

test('a public address is refused before anything is contacted, without repeating the body', async () => {
  const refused = await call('POST', '', { ...CODE, address: '8.8.8.8:5555' });
  expect(refused.status).toBe(400);
  const text = await refused.text();
  expect(text).toContain('address');
  expect(text).not.toContain('8.8.8.8');
  expect(text).not.toContain(CODE.code);
  expect(run).not.toHaveBeenCalled();
});

test('the status names the phone’s problem and that a phone can be connected', async () => {
  const status = await (
    await app.request('/device/status', { headers: { 'x-user': 'u1' } })
  ).json();
  expect(status).toMatchObject({
    phoneConnect: true,
    phoneProblems: [{ serial: 'R58M99999ZZ', transport: 'usb', problem: 'unauthorized' }],
  });
});

test.each([
  [SANDBOX_VARIANT_ENV, 'android'],
  ['FUNNY_LLM_PROXY_TOKEN', 'token'],
])('a sandbox (%s) neither offers nor starts it', async (name, value) => {
  process.env[name] = value;
  expect((await call('POST', '', { method: 'qr' }, 'in-sandbox')).status).toBe(400);
  expect((await read('in-sandbox')).pairing).toBeNull();
  const status = await app.request('/device/status', { headers: { 'x-user': 'u1' } });
  expect((await status.json()).phoneConnect).toBe(false);
  expect(run).not.toHaveBeenCalled();
});
