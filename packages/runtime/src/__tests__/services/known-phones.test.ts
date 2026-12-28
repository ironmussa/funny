/** The phones that were connected to a runner (openspec `device-connect-phone`, D7). */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type {
  ConnectedDevice,
  DeviceToolError,
  RunAdbOptions,
} from '../../services/device-automation/device-adb.js';
import {
  createKnownPhones,
  filePhoneStore,
} from '../../services/device-automation/known-phones.js';
import { onePerPhone } from '../../services/device-automation/phone-identity.js';

const USB = 'R58M1';
const WIFI = 'adb-R58M1-Ab1cd2._adb-tls-connect._tcp';
const ANNOUNCED = 'adb-R58M1-Ab1cd2\t_adb-tls-connect._tcp\t192.168.1.5:41235';

let dir: string;
let file: string;
let now = 1_000;
let connected: ConnectedDevice[] = [];
let announced: string[] = [];
/** What each serial answers to `ro.serialno`. */
let ids: Record<string, string> = {};
let calls: string[][] = [];
let enabled = true;
/** The phone comes online when adb is told to connect to it. */
let answersConnect = true;

const device = (serial: string, transportId = '1'): ConnectedDevice => ({
  serial,
  transportId,
  state: 'device',
  model: 'Pixel_8',
  isEmulator: serial.startsWith('emulator-'),
});

const adb = (args: string[], options: RunAdbOptions = {}): ResultAsync<string, DeviceToolError> => {
  calls.push(args);
  switch (args[0]) {
    case 'mdns':
      return okAsync(announced.join('\n'));
    case 'connect':
      if (answersConnect) connected = [...connected, device(WIFI, '9')];
      return okAsync('connected');
    case 'disconnect':
      connected = connected.filter(({ serial }) => serial !== args[1]);
      return okAsync('disconnected');
    default: {
      const id = ids[options.serial ?? ''];
      return id ? okAsync(`${id}\n`) : errAsync({ code: 'command-failed', message: 'closed' });
    }
  }
};

const make = () =>
  createKnownPhones({
    store: filePhoneStore(file),
    enabled: () => enabled,
    adb,
    devices: () => okAsync(connected),
    now: () => now,
    timings: { pollMs: 2, findMs: 30, connectMs: 40 },
  });
const listed = async (phones: ReturnType<typeof make>) =>
  phones.list((await phones.devices())._unsafeUnwrap());

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'known-phones-'));
  file = join(dir, 'device-phones.json');
  connected = [];
  announced = [];
  ids = { [USB]: 'R58M1', [WIFI]: 'R58M1' };
  calls = [];
  now = 1_000;
  enabled = true;
  answersConnect = true;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('remembering phones', () => {
  test('a phone that was connected is remembered by its hardware serial, in a private file', async () => {
    connected = [device(USB), device('emulator-5554', '2')];
    await make().devices();
    expect(statSync(file).mode & 0o777).toBe(0o600);
    connected = [];
    expect(await listed(make())).toEqual([
      { id: 'R58M1', model: 'Pixel_8', lastConnectedAt: 1_000, connected: false },
    ]);
  });

  test('the answer about the helper app outlives a new connection and a restart', async () => {
    connected = [device(USB)];
    const phones = make();
    await phones.devices();
    expect(phones.helperAnswer('R58M1')).toBeNull();
    phones.setHelperAnswer('R58M1', 'kept');
    connected = [device(USB, '7')];
    await phones.devices();
    expect(make().helperAnswer('R58M1')).toBe('kept');
  });

  test('by USB and by Wi-Fi it is one phone, shown by USB', async () => {
    connected = [device(WIFI, '2'), device(USB)];
    const phones = make();
    const devices = (await phones.devices())._unsafeUnwrap();
    expect(devices.map(({ hardwareId }) => hardwareId)).toEqual(['R58M1', 'R58M1']);
    expect(onePerPhone(devices).map(({ serial }) => serial)).toEqual([USB]);
    expect(await listed(phones)).toMatchObject([{ id: 'R58M1', connected: true }]);
  });

  test('the connection that works is shown, not the cable that does not', () => {
    const both = [device(USB), device(WIFI)].map((d) => ({ ...d, hardwareId: 'R58M1' }));
    both[0].state = 'offline';
    expect(onePerPhone(both).map(({ serial }) => serial)).toEqual([WIFI]);
  });

  test('its serial is read once per connection, and again at a reused address', async () => {
    const address = '192.168.1.5:41235';
    ids[address] = 'R58M1';
    connected = [device(address, '1')];
    const phones = make();
    await phones.devices();
    await phones.devices();
    expect(calls).toHaveLength(1);
    ids[address] = 'OTHER';
    connected = [device(address, '2')];
    expect((await phones.devices())._unsafeUnwrap()[0].hardwareId).toBe('OTHER');
  });

  test.each([['unknown'], ['0123456789ABCDEF'], ['a b; rm']])(
    'a serial that names no phone (%s) is not used',
    async (id) => {
      ids[USB] = id;
      connected = [device(USB)];
      expect((await make().devices())._unsafeUnwrap()[0].hardwareId).toBeUndefined();
    },
  );

  test('a sandbox remembers nothing, and an unreadable file is an empty list', async () => {
    enabled = false;
    connected = [device(USB)];
    expect(await listed(make())).toEqual([]);
    expect(calls).toEqual([]);
    writeFileSync(file, '{ nope');
    expect(make().list([])).toEqual([]);
  });
});

describe('reconnecting', () => {
  /** The phone was connected before and is away now. */
  async function away() {
    connected = [device(USB)];
    const phones = make();
    await phones.devices();
    connected = [];
    return phones;
  }

  test('a paired phone that announces itself is connected without a code', async () => {
    const phones = await away();
    announced = ['adb-R58M10-zzzzzz\t_adb-tls-connect._tcp\t192.168.1.9:1111', ANNOUNCED];
    expect(await phones.reconnect('R58M1')).toEqual({ state: 'connected', serial: WIFI });
    expect(calls).toContainEqual(['connect', '192.168.1.5:41235']);
  });

  test('says whether it was not found, or did not connect', async () => {
    const phones = await away();
    expect(await phones.reconnect('R58M1')).toEqual({ state: 'not-found' });
    announced = [ANNOUNCED];
    answersConnect = false;
    expect(await phones.reconnect('R58M1')).toEqual({ state: 'not-connected' });
  });

  test('a phone that is already back needs nothing; an unknown one is refused', async () => {
    const phones = await away();
    connected = [device(USB, '5')];
    calls = [];
    expect(await phones.reconnect('R58M1')).toEqual({ state: 'connected', serial: USB });
    expect(calls.some(([name]) => name === 'connect')).toBe(false);
    expect(await phones.reconnect('--help')).toBeNull();
  });
});

describe('forgetting', () => {
  test('disconnects Wi-Fi and takes it off the list, also while the cable stays', async () => {
    connected = [device(USB), device(WIFI, '2')];
    const phones = make();
    await phones.devices();
    expect(await phones.forget('R58M1')).toBe(true);
    expect(connected.map(({ serial }) => serial)).toEqual([USB]);
    // The panel looks again while the cable is still in.
    expect(await listed(phones)).toEqual([]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([]);
    expect(await phones.forget('R58M1')).toBe(false);
    // Plugged in again, it is a phone that was connected.
    connected = [];
    await phones.devices();
    connected = [device(USB, '7')];
    expect(await listed(phones)).toMatchObject([{ id: 'R58M1' }]);
  });
});
