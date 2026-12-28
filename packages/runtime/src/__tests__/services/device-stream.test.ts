import { afterEach, beforeEach, describe, expect, test, vi } from 'bun:test';

import { advanceTimersByTimeAsync } from '@funny/test-kit';

import {
  AccessUnitSplitter,
  DeviceStreamManager,
  parseDisplaySize,
  streamVideoSize,
  type DeviceStreamEvent,
  type RecorderProcess,
} from '../../services/device-automation/device-stream.js';

/** A NAL unit: a four-byte start code, the header (type), then the payload. */
function nal(type: number, ...payload: number[]): number[] {
  return [0, 0, 0, 1, type, ...payload];
}
const SPS = nal(0x67, 0x42, 0xc0, 0x2a);
const PPS = nal(0x68, 0xce);
/** A slice that begins a picture (`first_mb_in_slice` 0: the first bit is set). */
const idr = (...rest: number[]) => nal(0x65, 0xb8, ...rest);
const delta = (...rest: number[]) => nal(0x41, 0x9a, ...rest);
/** A slice that continues the picture of the slice before it. */
const moreOfPicture = (...rest: number[]) => nal(0x41, 0x1a, ...rest);

const bytes = (...parts: number[][]) => new Uint8Array(parts.flat());

describe('AccessUnitSplitter', () => {
  test('a unit ends where the next picture starts, and the keyframe keeps its parameter sets', () => {
    const splitter = new AccessUnitSplitter();
    const units = splitter.push(bytes(SPS, PPS, idr(1, 2), delta(3), delta(4)));
    expect(units.map((unit) => unit.key)).toEqual([true, false]);
    expect([...units[0]!.bytes]).toEqual([...SPS, ...PPS, ...idr(1, 2)]);
    expect([...units[1]!.bytes]).toEqual(delta(3));
    // The last frame has nothing after it: it comes out once the stream goes quiet.
    expect([...splitter.flush()!.bytes]).toEqual(delta(4));
    expect(splitter.flush()).toBeNull();
  });

  test('a frame that arrives in pieces is one unit', () => {
    const splitter = new AccessUnitSplitter();
    const stream = bytes(SPS, PPS, idr(1, 2, 3, 4), delta(5, 6, 7), delta(8));
    const units = [];
    // One byte at a time: start codes and headers are cut at every possible place.
    for (const byte of stream) units.push(...splitter.push(new Uint8Array([byte])));
    const last = splitter.flush();
    expect(units.map((unit) => [...unit.bytes])).toEqual([
      [...SPS, ...PPS, ...idr(1, 2, 3, 4)],
      delta(5, 6, 7),
    ]);
    expect([...last!.bytes]).toEqual(delta(8));
    expect(splitter.takeDamaged()).toBe(false);
  });

  test('the slices of one picture stay in one unit', () => {
    const splitter = new AccessUnitSplitter();
    const units = splitter.push(bytes(delta(1), moreOfPicture(2), delta(3)));
    expect(units).toHaveLength(1);
    expect([...units[0]!.bytes]).toEqual([...delta(1), ...moreOfPicture(2)]);
  });

  test('reports the rest of a frame that was flushed too early', () => {
    const splitter = new AccessUnitSplitter();
    splitter.push(bytes(SPS, PPS, idr(1, 2)));
    expect(splitter.flush()?.key).toBe(true);
    expect(splitter.takeDamaged()).toBe(false);
    // The flushed frame's remaining bytes, then the next frame.
    splitter.push(bytes([9, 9, 9], delta(3), delta(4)));
    expect(splitter.takeDamaged()).toBe(true);
    expect(splitter.takeDamaged()).toBe(false);
  });
});

describe('streamVideoSize', () => {
  test('scales a phone screen down to the width asked for', () => {
    expect(streamVideoSize({ width: 1080, height: 2400 }, 720)).toEqual({
      width: 720,
      height: 1600,
    });
  });

  test('never enlarges, and keeps both sides multiples of 8', () => {
    expect(streamVideoSize({ width: 540, height: 1170 }, 720)).toEqual({
      width: 536,
      height: 1160,
    });
  });
});

describe('parseDisplaySize', () => {
  test('reads the size as the screen is turned now', () => {
    const turned = 'init=1080x2400 420dpi cur=2400x1080 app=2400x1080 rng=1080x1080-2400x2400';
    expect(parseDisplaySize(turned)).toEqual({ width: 2400, height: 1080 });
    expect(parseDisplaySize('no displays')).toBeNull();
  });
});

/** A recorder whose output the test writes. */
function fakeRecorder() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let killed = false;
  const stdout = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const proc: RecorderProcess = {
    stdout,
    kill() {
      if (killed) return;
      killed = true;
      try {
        controller.close();
      } catch {
        // Already closed by the test.
      }
    },
  };
  return {
    proc,
    write: (...parts: number[][]) => controller.enqueue(bytes(...parts)),
    end: () => proc.kill(),
    get killed() {
      return killed;
    },
  };
}

function harness(
  options: { size?: { width: number; height: number } | null; freshMinAgeMs?: number } = {},
) {
  const recorders: ReturnType<typeof fakeRecorder>[] = [];
  /** What each recorder was started with. */
  const videos: Array<{ width: number; height: number; bitsPerSecond: number }> = [];
  const events: DeviceStreamEvent[] = [];
  const display = {
    size: options.size === undefined ? { width: 1080, height: 2400 } : options.size,
  };
  const manager = new DeviceStreamManager({
    spawn: (_serial, video) => {
      const recorder = fakeRecorder();
      recorders.push(recorder);
      videos.push(video);
      return recorder.proc;
    },
    displaySize: async () => display.size,
    emit: (_userId, event) => events.push(event),
    idleFlushMs: 5,
    keepaliveMs: 10_000,
    freshMinAgeMs: options.freshMinAgeMs,
  });
  const frames = () => events.flatMap((event) => (event.type === 'stream' ? [event.data] : []));
  const states = () => events.flatMap((event) => (event.type === 'state' ? [event.state] : []));
  return { manager, recorders, videos, frames, states, display };
}

/**
 * Let the manager read what the recorder wrote, then move the fake clock past
 * its idle flush. No real time passes, so a busy machine changes nothing.
 */
const settle = (ms = 25) => advanceTimersByTimeAsync(ms);

describe('DeviceStreamManager', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('sends each frame of the recorder in order, the last one once the stream goes quiet', async () => {
    const { manager, recorders, frames } = harness();
    const started = await manager.start('u1', { serial: 'emulator-5554' });
    expect(started).toEqual({
      state: 'live',
      width: 720,
      height: 1600,
      deviceWidth: 1080,
      deviceHeight: 2400,
    });
    recorders[0]!.write(SPS, PPS, idr(1), delta(2));
    await settle();
    expect(frames().map((frame) => [frame.seq, frame.key])).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(frames()[0]).toMatchObject({ serial: 'emulator-5554', width: 720, height: 1600 });
    expect(frames()[1]!.data).toBe(Buffer.from(delta(2)).toString('base64'));
    manager.stopAll();
  });

  test('a renewal keeps the recorder; a fresh start replaces it for a new keyframe', async () => {
    const { manager, recorders } = harness();
    await manager.start('u1', { serial: 'emulator-5554' });
    await manager.start('u1', { serial: 'emulator-5554' });
    expect(recorders).toHaveLength(1);
    // Too soon after the start: its keyframe is still on its way.
    await manager.start('u1', { serial: 'emulator-5554', fresh: true });
    expect(recorders).toHaveLength(1);
    manager.stopAll();
  });

  test('a fresh start replaces a recorder old enough to have sent its keyframe', async () => {
    const { manager, recorders, frames } = harness({ freshMinAgeMs: 0 });
    await manager.start('u1', { serial: 'emulator-5554' });
    recorders[0]!.write(SPS, PPS, idr(1), delta(2));
    await settle();
    await manager.start('u1', { serial: 'emulator-5554', fresh: true });
    expect(recorders).toHaveLength(2);
    expect(recorders[0]!.killed).toBe(true);
    recorders[1]!.write(SPS, PPS, idr(3));
    await settle();
    // A new stream numbers its frames from 1: the browser starts again at its keyframe.
    expect(frames().at(-1)).toMatchObject({
      seq: 1,
      key: true,
      data: Buffer.from(bytes(SPS, PPS, idr(3))).toString('base64'),
    });
    manager.stopAll();
  });

  test('the quality decides the video’s size and bitrate, and another one starts the recorder again', async () => {
    const { manager, recorders, videos } = harness();
    await manager.start('u1', { serial: 'emulator-5554' });
    const high = await manager.start('u1', { serial: 'emulator-5554', quality: 'high' });
    expect(high).toMatchObject({ state: 'live', width: 1080, height: 2400 });
    // The same quality again is a renewal.
    await manager.start('u1', { serial: 'emulator-5554', quality: 'high' });
    await manager.start('u1', { serial: 'emulator-5554', quality: 'saver' });
    expect(recorders.map((recorder) => recorder.killed)).toEqual([true, true, false]);
    expect(videos).toEqual([
      { width: 720, height: 1600, bitsPerSecond: 4_000_000 },
      { width: 1080, height: 2400, bitsPerSecond: 8_000_000 },
      { width: 480, height: 1064, bitsPerSecond: 1_500_000 },
    ]);
    manager.stopAll();
  });

  test('a turned screen starts the recorder again with the new size', async () => {
    const { manager, recorders, display } = harness();
    await manager.start('u1', { serial: 'emulator-5554' });
    display.size = { width: 2400, height: 1080 };
    const turned = await manager.start('u1', { serial: 'emulator-5554' });
    expect(turned).toMatchObject({ width: 720, height: 328, deviceWidth: 2400 });
    expect(recorders).toHaveLength(2);
    expect(recorders[0]!.killed).toBe(true);
    manager.stopAll();
  });

  test('a recorder that reached its time limit is followed by the next one', async () => {
    const { manager, recorders, frames, states } = harness();
    await manager.start('u1', { serial: 'emulator-5554' });
    recorders[0]!.write(SPS, PPS, idr(1));
    await settle();
    recorders[0]!.end();
    await settle();
    expect(recorders).toHaveLength(2);
    recorders[1]!.write(SPS, PPS, idr(2));
    await settle();
    // The numbering goes on, so the browser sees no gap.
    expect(frames().map((frame) => frame.seq)).toEqual([1, 2]);
    expect(states()).toEqual([]);
    manager.stopAll();
  });

  test('a device that sends no video is reported as unavailable, not retried forever', async () => {
    const { manager, recorders, states } = harness();
    await manager.start('u1', { serial: 'emulator-5554' });
    recorders[0]!.end();
    await settle();
    recorders[1]!.end();
    await settle();
    expect(recorders).toHaveLength(2);
    expect(states()).toEqual(['unavailable']);
  });

  test('each device of a user has its own stream', async () => {
    const { manager, recorders, states } = harness();
    await manager.start('u1', { serial: 'emulator-5554' });
    await manager.start('u1', { serial: 'emulator-5556' });
    expect(recorders).toHaveLength(2);
    expect(recorders[0]!.killed).toBe(false);
    manager.stop('u1', 'emulator-5554');
    expect(recorders.map((recorder) => recorder.killed)).toEqual([true, false]);
    expect(states()).toEqual(['stopped']);
    manager.stopAll();
  });

  test('a stream nobody renews stops', async () => {
    const recorders: ReturnType<typeof fakeRecorder>[] = [];
    const events: DeviceStreamEvent[] = [];
    const manager = new DeviceStreamManager({
      spawn: () => {
        const recorder = fakeRecorder();
        recorders.push(recorder);
        return recorder.proc;
      },
      displaySize: async () => ({ width: 1080, height: 2400 }),
      emit: (_userId, event) => events.push(event),
      keepaliveMs: 40,
    });
    await manager.start('u1', { serial: 'emulator-5554' });
    await settle(200);
    expect(recorders[0]!.killed).toBe(true);
    expect(events).toEqual([{ type: 'state', serial: 'emulator-5554', state: 'stopped' }]);
  });

  test('without a screen size there is no stream', async () => {
    const { manager, recorders } = harness({ size: null });
    const started = await manager.start('u1', { serial: 'gone' });
    expect(started.state).toBe('unavailable');
    expect(recorders).toHaveLength(0);
  });
});
