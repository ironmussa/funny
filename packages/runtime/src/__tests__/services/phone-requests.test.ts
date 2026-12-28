/**
 * Phones and threads: one phone by two serials (openspec `device-connect-phone`,
 * D7) and the agents' requests for one (D8).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { fileLeaseStore } from '../../services/device-automation/device-lease-store.js';
import type { DeviceLeases } from '../../services/device-automation/device-leases.js';
import {
  nextPhoneRequestState,
  PHONE_REQUEST_STATES,
} from '../../services/device-automation/phone-request-state.js';
import { PHONE_REQUEST_MS } from '../../services/device-automation/phone-requests.js';
import { DeviceLeaseWorld } from '../helpers/device-lease-world.js';

const USB = 'R58M1';
const WIFI = '192.168.1.5:41235';
const who = (threadId: string) => ({ threadId, userId: 'u-1' });

let world: DeviceLeaseWorld;
let leases: DeviceLeases;
beforeEach(() => {
  world = new DeviceLeaseWorld();
  leases = world.leases();
});
afterEach(() => leases.close());

const ask = async (threadId: string, reason?: string) =>
  (await leases.askForPhone(who(threadId), reason))._unsafeUnwrap();
/** The id of the request the thread now waits with. */
async function askAndWait(threadId: string, reason?: string): Promise<string> {
  const answer = await ask(threadId, reason);
  if (answer.kind !== 'pending') throw new Error('A phone was free');
  return answer.id;
}
const stateOf = (id: string) => leases.phoneRequest('u-1', id)?.state;
const wokenThreads = () => world.wakes.map(({ threadId }) => threadId);
const held = async () => (await leases.overview('u-1', world.connected())).leases;

describe('a phone connected by USB and by Wi-Fi', () => {
  beforeEach(() => {
    world.phone(WIFI, 'HW1');
    world.phone(USB, 'HW1');
  });

  test('is one free device: the agent is not asked to choose', async () => {
    expect((await leases.use(who('A')))._unsafeUnwrap()).toBe(USB);
  });

  test('is refused to another thread by either serial', async () => {
    await leases.use(who('A'), WIFI);
    for (const serial of [USB, WIFI, undefined]) {
      expect((await leases.use(who('B'), serial))._unsafeUnwrapErr().code).toBe('device-in-use');
    }
  });

  test('keeps its reservation when one of the two connections ends', async () => {
    await leases.use(who('A'));
    world.machines.delete(USB);
    await leases.scan();
    await leases.scan();
    expect((await leases.use(who('A')))._unsafeUnwrap()).toBe(WIFI);
    expect((await leases.use(who('B'))).isErr()).toBe(true);
    expect(await held()).toMatchObject([{ serial: WIFI, threadId: 'A' }]);
  });

  test('the user releases it by the serial the panel shows', async () => {
    await leases.use(who('A'), WIFI);
    expect(await held()).toMatchObject([{ serial: USB }]);
    expect((await leases.release(USB)).isOk()).toBe(true);
    await world.settle();
    expect(await held()).toEqual([]);
  });

  test('two different phones are still two', async () => {
    world.phone('OTHER', 'HW2');
    expect((await leases.use(who('A')))._unsafeUnwrapErr().code).toBe('ambiguous-device');
  });
});

describe('asking for a phone', () => {
  test('every state and event', () => {
    const next = PHONE_REQUEST_STATES.map((state) =>
      (['connect', 'decline', 'expire', 'cancel'] as const).map((event) =>
        nextPhoneRequestState(state, event),
      ),
    );
    expect(next).toEqual([
      ['connected', 'declined', 'expired', 'cancelled'],
      ...Array.from({ length: 4 }, () => [null, null, null, null]),
    ]);
  });

  test('a free phone is reserved at once, and asking again answers the same one', async () => {
    world.phone(USB);
    world.userEmulator('emulator-5554', 'Pixel');
    expect(await ask('A')).toEqual({ kind: 'ready', serial: USB });
    expect(await ask('A')).toEqual({ kind: 'ready', serial: USB });
    expect((await ask('B')).kind).toBe('pending');
    expect(world.wakes).toEqual([]);
  });

  test('a second call answers the request that already waits', async () => {
    const id = await askAndWait('A', '  Try the game with touch  ');
    expect(await ask('A')).toEqual({ kind: 'pending', id, asked: false });
    expect(leases.phoneRequest('u-1', id)).toMatchObject({
      reason: 'Try the game with touch',
      state: 'pending',
      expiresAt: world.now + PHONE_REQUEST_MS,
    });
  });

  test('two threads wait: the first gets the phone and is woken once, the other keeps waiting', async () => {
    const [a, b] = [await askAndWait('A'), await askAndWait('B')];
    world.phone(USB);
    await Promise.all([leases.phoneArrived(), leases.scan()]);
    await leases.scan();
    expect(wokenThreads()).toEqual(['A']);
    expect(world.wakes[0].text).toContain(USB);
    expect([stateOf(a), stateOf(b)]).toEqual(['connected', 'pending']);
    expect((await leases.use(who('B'))).isErr()).toBe(true);
    // The first is done with it.
    await leases.stop('A');
    await leases.phoneArrived();
    expect(wokenThreads()).toEqual(['A', 'B']);
    expect(world.phoneOutcomes).toEqual(['connected', 'connected']);
  });

  test('a thread that uses the phone before it is told is not woken', async () => {
    const id = await askAndWait('A');
    world.phone(USB);
    await leases.use(who('A'));
    await leases.scan();
    expect(stateOf(id)).toBe('connected');
    expect(world.wakes).toEqual([]);
  });

  test('declined: the thread is told once, and a later phone is not given to it', async () => {
    const id = await askAndWait('A');
    expect(leases.declinePhone('u-1', id)?.state).toBe('declined');
    expect(leases.declinePhone('u-1', id)?.state).toBe('declined');
    world.phone(USB);
    await leases.scan();
    expect(world.wakes).toHaveLength(1);
    expect(world.wakes[0].text).toContain('declined');
    expect(await held()).toEqual([]);
  });

  test('declined while the phone is being given: the phone stays free', async () => {
    const deps = world.deps();
    let declineNow = () => {};
    const thread = deps.thread;
    world.deps = () => ({
      ...deps,
      thread: async (threadId) => {
        declineNow();
        return thread(threadId);
      },
    });
    leases = world.leases();
    const id = await askAndWait('A');
    declineNow = () => void leases.declinePhone('u-1', id);
    world.phone(USB);
    await leases.phoneArrived();
    expect(stateOf(id)).toBe('declined');
    declineNow = () => {};
    expect(await held()).toEqual([]);
    expect(world.wakes).toHaveLength(1);
  });

  test('nobody answers for 30 minutes: it expires and its thread is told once', async () => {
    const id = await askAndWait('A');
    world.now += PHONE_REQUEST_MS - 1;
    await leases.scan();
    expect(world.wakes).toEqual([]);
    world.now += 1;
    await leases.scan();
    await leases.scan();
    expect(stateOf(id)).toBe('expired');
    expect(world.wakes).toHaveLength(1);
    expect(world.wakes[0].text).toContain('expired');
  });

  test('a thread that is gone is not woken; one the server does not know of waits', async () => {
    const id = await askAndWait('A');
    world.phone(USB);
    world.threads.set('A', 'unknown');
    await leases.scan();
    expect(stateOf(id)).toBe('pending');
    world.threads.set('A', 'gone');
    await leases.scan();
    expect(stateOf(id)).toBe('cancelled');
    expect(world.wakes).toEqual([]);
    expect(await held()).toEqual([]);
  });

  test('device_stop withdraws the request', async () => {
    const id = await askAndWait('A');
    expect((await leases.stop('A'))._unsafeUnwrap()).toContain('no longer asks');
    expect(stateOf(id)).toBe('cancelled');
    expect((await leases.stop('A')).isErr()).toBe(true);
  });

  test('a thread that cannot be woken gives the phone back', async () => {
    await askAndWait('A');
    world.wakeFails = true;
    world.phone(USB);
    await leases.phoneArrived();
    await world.settle();
    expect(await held()).toEqual([]);
  });

  test('another user’s request is not found', async () => {
    const id = await askAndWait('A');
    expect(leases.phoneRequest('u-2', id)).toBeNull();
    expect(leases.declinePhone('u-2', id)).toBeNull();
    expect(stateOf(id)).toBe('pending');
  });

  test('the last 50 settled requests are kept for their cards', async () => {
    const first = await askAndWait('A');
    await leases.stop('A');
    for (let i = 0; i < 50; i++) {
      await askAndWait('A');
      await leases.stop('A');
    }
    const waiting = await askAndWait('A');
    expect(leases.phoneRequest('u-1', first)).toBeNull();
    expect(stateOf(waiting)).toBe('pending');
    expect(world.saved.phoneRequests).toHaveLength(51);
  });

  test('a restart keeps the request, and the phone then goes to its thread', async () => {
    const id = await askAndWait('A');
    leases.close();
    leases = world.leases();
    await leases.resume();
    expect(stateOf(id)).toBe('pending');
    world.phone(USB);
    await leases.phoneArrived();
    expect(wokenThreads()).toEqual(['A']);
  });
});

test('a book from before the requests keeps its reservations', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lease-book-'));
  try {
    const file = join(dir, 'device-leases.json');
    const lease = {
      threadId: 'A',
      userId: 'u-1',
      serial: USB,
      avd: null,
      origin: 'user',
      pid: null,
      state: 'ready',
      since: 1,
      activeAt: 1,
      wake: false,
    };
    writeFileSync(file, JSON.stringify({ leases: [lease], waiters: [], notices: {} }));
    expect(fileLeaseStore(file).load()).toEqual({
      leases: [{ ...lease, hardwareId: null }],
      waiters: [],
      phoneRequests: [],
      helperDevices: [],
      notices: {},
    } as never);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
