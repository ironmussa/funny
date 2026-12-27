import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  LEASE_STATES,
  nextLeaseState,
} from '../../services/device-automation/device-lease-state.js';
import { emptyBook, fileLeaseStore } from '../../services/device-automation/device-lease-store.js';
import {
  IDLE_ALONE_MS,
  IDLE_WITH_LINE_MS,
  type DeviceLeases,
} from '../../services/device-automation/device-leases.js';
import { BOOT_MS, DeviceLeaseWorld } from '../helpers/device-lease-world.js';

const AVD = 'dvb_test';
const who = (threadId: string) => ({ threadId, userId: 'u-1' });
const ask = (leases: DeviceLeases, threadId: string, avd = AVD, waitMs = 90_000) =>
  leases.start({ ...who(threadId), avd }, waitMs);

/** `device_start` of a thread, waited for until its emulator booted. */
async function startAndBoot(world: DeviceLeaseWorld, leases: DeviceLeases, threadId: string) {
  const answer = ask(leases, threadId);
  await world.advance(BOOT_MS + 5_000);
  return (await answer)._unsafeUnwrap();
}

const state = async (world: DeviceLeaseWorld, leases: DeviceLeases) => {
  const { leases: held, line } = await leases.overview('u-1', world.connected());
  return {
    held: Object.fromEntries(held.map((lease) => [lease.serial, lease.threadId])),
    line: line.map((waiter) => waiter.threadId),
  };
};

describe('the life of a reservation', () => {
  test('every state and event', () => {
    const table = LEASE_STATES.map((from) => [
      from,
      nextLeaseState(from, 'booted'),
      nextLeaseState(from, 'end'),
      nextLeaseState(from, 'gone'),
    ]);
    expect(table).toEqual([
      ['starting', 'ready', 'releasing', 'ended'],
      ['ready', null, 'releasing', 'ended'],
      ['releasing', null, null, 'ended'],
    ]);
  });
});

describe('starting an emulator', () => {
  test('a free place boots one; asking again answers the same one', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    expect(await startAndBoot(world, leases, 'A')).toMatchObject({
      kind: 'ready',
      serial: 'emulator-5554',
    });
    expect((await ask(leases, 'A'))._unsafeUnwrap()).toMatchObject({ serial: 'emulator-5554' });
    expect(world.machines.size).toBe(1);
    expect(world.wakes).toEqual([]);
  });

  test('two calls at once for one place: one boots, the other waits in line', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    const both = [ask(leases, 'A'), ask(leases, 'B')];
    await world.advance(BOOT_MS + 5_000);
    const [a, b] = (await Promise.all(both)).map((answer) => answer._unsafeUnwrap());
    expect(a.kind).toBe('ready');
    expect(b).toEqual({
      kind: 'queued',
      position: 1,
      holders: ['emulator-5554: thread "Title of A"'],
    });
    expect(world.machines.size).toBe(1);
  });

  test('with a limit of 2, two threads get an emulator each from one AVD', async () => {
    const world = new DeviceLeaseWorld();
    world.limit = 2;
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    expect(await startAndBoot(world, leases, 'B')).toMatchObject({ serial: 'emulator-5556' });
    expect((await ask(leases, 'C'))._unsafeUnwrap()).toMatchObject({ kind: 'queued' });
  });

  test('the user’s own running emulator of that AVD is lent, not started twice', async () => {
    const world = new DeviceLeaseWorld();
    world.userEmulator('emulator-5554', AVD);
    const leases = world.leases();
    expect(await startAndBoot(world, leases, 'A')).toMatchObject({ reused: true });
    expect((await leases.stop('A'))._unsafeUnwrap()).toContain('keeps running');
    expect([...world.machines.keys()]).toEqual(['emulator-5554']);
    expect(await state(world, leases)).toEqual({ held: {}, line: [] });
  });

  test('while a thread has the user’s emulator, others wait for it: no copy runs beside it', async () => {
    const world = new DeviceLeaseWorld();
    world.limit = 3;
    world.userEmulator('emulator-5554', AVD);
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    expect((await ask(leases, 'B'))._unsafeUnwrap()).toMatchObject({ kind: 'queued' });
    expect([...world.machines.keys()]).toEqual(['emulator-5554']);
    await leases.stop('A');
    await world.advance(5_000);
    expect(await state(world, leases)).toMatchObject({ held: { 'emulator-5554': 'B' }, line: [] });
  });

  test('an emulator of another AVD the user left on counts towards the limit', async () => {
    const world = new DeviceLeaseWorld();
    world.userEmulator('emulator-5554', 'Pixel_8');
    expect((await ask(world.leases(), 'A'))._unsafeUnwrap()).toMatchObject({
      kind: 'queued',
      position: 1,
    });
  });

  test('a phone does not count towards the limit', async () => {
    const world = new DeviceLeaseWorld();
    world.phone('R58M');
    expect(await startAndBoot(world, world.leases(), 'A')).toMatchObject({ kind: 'ready' });
  });

  test('a boot slower than the call wakes the thread when it is ready', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    const answer = ask(leases, 'A', AVD, 5_000);
    await world.advance(6_000);
    expect((await answer)._unsafeUnwrap()).toEqual({ kind: 'booting', serial: 'emulator-5554' });
    expect(world.wakes).toEqual([]);
    await world.advance(BOOT_MS);
    expect(world.wakes).toHaveLength(1);
    expect(world.wakes[0].text).toContain('adb -s emulator-5554');
  });

  test('an emulator that exits while booting fails the call with its last output', async () => {
    const world = new DeviceLeaseWorld();
    world.broken.add(AVD);
    const leases = world.leases();
    const answer = ask(leases, 'A');
    await world.advance(5_000);
    const failed = (await answer)._unsafeUnwrapErr();
    expect(failed.message).toContain('Segmentation fault');
    await world.advance(5_000);
    expect(await state(world, leases)).toEqual({ held: {}, line: [] });
    expect(world.ended).toEqual(['boot-failed']);
  });
});

describe('the line', () => {
  test('a stop hands a new emulator to the next thread and wakes it once it booted', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    const first = world.machines.get('emulator-5554')?.pid;
    await ask(leases, 'B');
    await ask(leases, 'C');
    expect((await ask(leases, 'C'))._unsafeUnwrap()).toMatchObject({ position: 2 });

    expect((await leases.stop('A')).isOk()).toBe(true);
    await world.settle();
    expect(await state(world, leases)).toEqual({ held: { 'emulator-5554': 'B' }, line: ['C'] });
    expect(world.wakes).toEqual([]);
    await world.advance(BOOT_MS + 5_000);
    expect(world.wakes.map(({ threadId }) => threadId)).toEqual(['B']);
    // Not A's emulator passed on, but another one.
    expect(world.machines.get('emulator-5554')?.pid).not.toBe(first);
    expect(world.waits).toEqual([0]);
    expect(world.lineLengths).toContain(2);
  });

  test('a failed boot tells the thread why and serves the next', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    world.broken.add('broken');
    await ask(leases, 'B', 'broken');
    await ask(leases, 'C');
    await leases.stop('A');
    await world.advance(BOOT_MS + 20_000);
    expect(world.wakes.map(({ threadId }) => threadId)).toEqual(['B', 'C']);
    expect(world.wakes[0].text).toContain('did not start');
    expect((await state(world, leases)).held).toEqual({ 'emulator-5554': 'C' });
  });

  test('a thread that cannot be woken gives its emulator back', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    await ask(leases, 'B');
    world.wakeFails = true;
    await leases.stop('A');
    await world.advance(BOOT_MS + 5_000);
    expect(world.ended).toEqual(['stopped', 'wake-failed']);
    expect(world.machines.size).toBe(0);
  });

  test('a raised limit serves the line; a lowered one stops nothing', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    await ask(leases, 'B');
    world.limit = 2;
    await leases.scan();
    await world.advance(BOOT_MS + 5_000);
    expect(world.wakes.map(({ threadId }) => threadId)).toEqual(['B']);

    world.limit = 1;
    await ask(leases, 'C');
    await leases.scan();
    expect(world.machines.size).toBe(2);
    await leases.stop('A');
    await world.settle();
    // Still one running, which is the limit.
    expect((await state(world, leases)).line).toEqual(['C']);
  });

  test('an archived thread leaves the line, and the user can take one out', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    for (const id of ['B', 'C', 'D']) await ask(leases, id);
    world.threads.set('B', 'gone');
    await leases.scan();
    expect((await state(world, leases)).line).toEqual(['C', 'D']);
    expect((await leases.removeFromLine('C')).isOk()).toBe(true);
    await world.settle();
    expect((await state(world, leases)).line).toEqual(['D']);
    expect(world.wakes).toEqual([
      { threadId: 'C', text: expect.stringContaining('took this thread out of the line') },
    ]);
    expect((await leases.removeFromLine('C')).isErr()).toBe(true);
  });

  test('device_stop of a waiting thread leaves the line', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    await ask(leases, 'B');
    expect((await leases.stop('B')).isOk()).toBe(true);
    expect((await state(world, leases)).line).toEqual([]);
  });
});

describe('using a device', () => {
  test('another thread’s emulator is refused by name, with or without its serial', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    for (const serial of [undefined, 'emulator-5554']) {
      const refused = (await leases.use(who('B'), serial))._unsafeUnwrapErr();
      expect(refused.code).toBe('device-in-use');
      expect(refused.message).toContain('Title of A');
      expect(refused.message).toContain('device_start');
    }
    const stop = (await leases.stop('B', 'emulator-5554'))._unsafeUnwrapErr();
    expect(stop.message).toContain('Title of A');
    expect(world.machines.size).toBe(1);
  });

  test('a free phone is reserved by the first thread that uses it', async () => {
    const world = new DeviceLeaseWorld();
    world.phone('R58M');
    const leases = world.leases();
    expect((await leases.use(who('A')))._unsafeUnwrap()).toBe('R58M');
    expect((await leases.use(who('B'))).isErr()).toBe(true);
    await leases.stop('A');
    expect((await leases.use(who('B')))._unsafeUnwrap()).toBe('R58M');
    expect(world.machines.size).toBe(1);
  });

  test('a thread uses one emulator at a time', async () => {
    const world = new DeviceLeaseWorld();
    world.userEmulator('emulator-5554', AVD);
    world.userEmulator('emulator-5556', AVD);
    const leases = world.leases();
    expect((await leases.use(who('A')))._unsafeUnwrapErr().code).toBe('ambiguous-device');
    expect((await leases.use(who('A'), 'emulator-5554')).isOk()).toBe(true);
    expect((await leases.use(who('A'), 'emulator-5556')).isErr()).toBe(true);
    expect((await leases.use(who('A')))._unsafeUnwrap()).toBe('emulator-5554');
  });

  test('an emulator that died is reported with its last output, and its place is free', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    world.machines.clear();
    const failed = (await leases.use(who('A')))._unsafeUnwrapErr();
    expect(failed.message).toContain('Segmentation fault');
    expect(await state(world, leases)).toEqual({ held: {}, line: [] });
    expect(world.ended).toEqual(['exited']);
  });

  test('device_start after a crash starts another and says what happened', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    world.machines.clear();
    expect(await startAndBoot(world, leases, 'A')).toMatchObject({
      kind: 'ready',
      notice: expect.stringContaining('Segmentation fault'),
    });
  });
});

describe('the end of a reservation', () => {
  async function idleFor(world: DeviceLeaseWorld, leases: DeviceLeases, ms: number) {
    world.now += ms;
    await leases.scan();
    await world.advance(0);
  }

  test('a working thread keeps it however long, with others waiting', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    await ask(leases, 'B');
    for (let i = 0; i < 10; i++) await idleFor(world, leases, IDLE_WITH_LINE_MS);
    expect((await state(world, leases)).held).toEqual({ 'emulator-5554': 'A' });
  });

  test('after the turn it ends in 2 minutes when a thread waits', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    await ask(leases, 'B');
    await leases.scan();
    world.threads.set('A', 'idle');
    await idleFor(world, leases, IDLE_WITH_LINE_MS - 1);
    expect((await state(world, leases)).held).toEqual({ 'emulator-5554': 'A' });
    await idleFor(world, leases, 1);
    expect((await state(world, leases)).held).toEqual({ 'emulator-5554': 'B' });
    // A learns it on its next call.
    expect((await leases.use(who('A')))._unsafeUnwrapErr().message).toContain('given back');
  });

  test('after the turn it ends in 15 minutes when nobody waits, or later if a panel shows it', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    world.threads.set('A', 'idle');
    await idleFor(world, leases, IDLE_ALONE_MS - 60_000);
    expect(world.machines.size).toBe(1);
    leases.viewed('emulator-5554');
    await idleFor(world, leases, IDLE_ALONE_MS - 1);
    expect(world.machines.size).toBe(1);
    await idleFor(world, leases, 1);
    expect(world.machines.size).toBe(0);
    expect(world.ended).toEqual(['idle']);
  });

  test('it ends when the thread is archived or deleted, not when it cannot be read', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    world.threads.set('A', 'unknown');
    await idleFor(world, leases, IDLE_ALONE_MS * 2);
    expect(world.machines.size).toBe(1);
    world.threads.set('A', 'gone');
    await idleFor(world, leases, 0);
    expect(world.machines.size).toBe(0);
    expect(world.ended).toEqual(['thread-gone']);
  });

  test('the user’s release serves the next thread and is told to the first', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    await startAndBoot(world, leases, 'A');
    await ask(leases, 'B');
    expect((await leases.release('emulator-5554')).isOk()).toBe(true);
    await world.settle();
    expect((await state(world, leases)).held).toEqual({ 'emulator-5554': 'B' });
    expect((await leases.use(who('A')))._unsafeUnwrapErr().message).toContain('The user released');
    expect((await leases.release('emulator-5560')).isErr()).toBe(true);
  });

  test('a release while the process starts leaves no emulator behind', async () => {
    const world = new DeviceLeaseWorld();
    const leases = world.leases();
    world.onStart = () => void leases.release('emulator-5554');
    const answer = ask(leases, 'A');
    await world.advance(5_000);
    expect((await answer).isErr()).toBe(true);
    expect(world.machines.size).toBe(0);
    expect(await state(world, leases)).toEqual({ held: {}, line: [] });
  });

  test('a device missing for one scan keeps its reservation', async () => {
    const world = new DeviceLeaseWorld();
    world.phone('R58M');
    const leases = world.leases();
    await leases.use(who('A'));
    const phone = world.machines.get('R58M')!;
    world.machines.clear();
    await leases.scan();
    world.machines.set('R58M', phone);
    await leases.scan();
    expect((await state(world, leases)).held).toEqual({ R58M: 'A' });
    world.machines.clear();
    await leases.scan();
    await leases.scan();
    expect((await state(world, leases)).held).toEqual({});
  });
});

describe('a restart of the runner', () => {
  async function holderAndLine() {
    const world = new DeviceLeaseWorld();
    const before = world.leases();
    await startAndBoot(world, before, 'A');
    await ask(before, 'B');
    return world;
  }

  test('keeps the holder of a running emulator and the line', async () => {
    const world = await holderAndLine();
    const after = world.leases();
    await after.resume();
    expect(await state(world, after)).toEqual({ held: { 'emulator-5554': 'A' }, line: ['B'] });
    after.close();
  });

  test('drops an emulator that is gone and serves the line', async () => {
    const world = await holderAndLine();
    world.machines.clear();
    const after = world.leases();
    await after.resume();
    await world.advance(BOOT_MS + 5_000);
    expect((await state(world, after)).held).toEqual({ 'emulator-5554': 'B' });
    expect(world.wakes.map(({ threadId }) => threadId)).toEqual(['B']);
    after.close();
  });

  test('drops a serial that now runs another AVD, without stopping it', async () => {
    const world = await holderAndLine();
    world.userEmulator('emulator-5554', 'Pixel_8');
    const after = world.leases();
    await after.resume();
    expect(await state(world, after)).toEqual({ held: {}, line: ['B'] });
    expect(world.machines.size).toBe(1);
    after.close();
  });

  test('a boot under way goes on, and its thread is woken', async () => {
    const world = new DeviceLeaseWorld();
    void ask(world.leases(), 'A');
    await world.advance(4_000);
    const saved = structuredClone(world.saved);
    const after = world.leases();
    world.saved = saved;
    await after.resume();
    await world.advance(BOOT_MS);
    expect(world.wakes.map(({ threadId }) => threadId)).toEqual(['A']);
    after.close();
  });

  test('with adb down at startup nothing is forgotten', async () => {
    const world = await holderAndLine();
    world.adbDown = true;
    const after = world.leases();
    await after.resume();
    expect(await state(world, after)).toEqual({ held: { 'emulator-5554': 'A' }, line: ['B'] });
    after.close();
  });

  test('the file keeps the book, and an unreadable one is an empty book', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'device-leases-')), 'leases.json');
    const store = fileLeaseStore(file);
    expect(store.load()).toEqual(emptyBook());
    const book = {
      ...emptyBook(),
      waiters: [{ threadId: 'B', userId: 'u-1', avd: AVD, since: 5 }],
    };
    store.save(book);
    expect(fileLeaseStore(file).load()).toEqual(book);
    writeFileSync(file, '{"leases": [{"broken"');
    expect(store.load()).toEqual(emptyBook());
    // A full or read-only disk must not take the runner down.
    expect(() => fileLeaseStore('/nonexistent/leases.json').save(book)).not.toThrow();
  });
});
