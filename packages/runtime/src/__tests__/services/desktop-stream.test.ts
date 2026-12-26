/**
 * The live desktop stream: frames parsed from the helper's stdout reach the
 * user, its state follows the helper's status lines, a stream nobody renews
 * stops, and a runner with no screen answers `unavailable` without spawning.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { waitFor } from '@funny/test-kit';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  capturePython,
  DesktopStreamManager,
  desktopStreamBackend,
  type DesktopStreamEvent,
  type DesktopStreamHelperStatus,
} from '../../services/desktop-automation/desktop-stream.js';

interface FakeHelper {
  args: string[];
  /** kind: 0 JPEG, 1 H.264 keyframe, 2 H.264 delta frame. */
  frame(payload: Uint8Array, width: number, height: number, kind?: number): void;
  status(line: DesktopStreamHelperStatus): void;
  exit(code: number): void;
  killed: () => boolean;
}

function fakeSpawn(helpers: FakeHelper[]) {
  return (args: string[]) => {
    let out!: ReadableStreamDefaultController<Uint8Array>;
    let err!: ReadableStreamDefaultController<Uint8Array>;
    let resolveExit!: (code: number) => void;
    let killed = false;
    const stdout = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
    const stderr = new ReadableStream<Uint8Array>({ start: (c) => void (err = c) });
    const exited = new Promise<number>((r) => (resolveExit = r));
    const exit = (code: number) => {
      try {
        out.close();
        err.close();
      } catch {
        // Already closed.
      }
      resolveExit(code);
    };
    helpers.push({
      args,
      frame(payload, width, height, kind = 0) {
        const header = new Uint8Array(16);
        const view = new DataView(header.buffer);
        view.setUint32(0, payload.length);
        view.setUint32(4, width);
        view.setUint32(8, height);
        view.setUint32(12, kind);
        // Split across chunks, as a pipe may deliver it.
        out.enqueue(header.subarray(0, 5));
        out.enqueue(new Uint8Array([...header.subarray(5), ...payload]));
      },
      status(line) {
        err.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`));
      },
      exit,
      killed: () => killed,
    });
    return {
      stdout,
      stderr,
      exited,
      kill: () => {
        killed = true;
        exit(143);
      },
    };
  };
}

const eventually = { timeout: 10_000, interval: 5 };

describe('desktop stream', () => {
  let dir: string;
  let helpers: FakeHelper[];
  let events: Array<{ userId: string } & DesktopStreamEvent>;
  let manager: DesktopStreamManager;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'desktop-stream-'));
    helpers = [];
    events = [];
    manager = managerKeeping(60_000);
  });

  /** A manager that stops a stream not renewed for `keepaliveMs`. */
  function managerKeeping(keepaliveMs: number) {
    return new DesktopStreamManager({
      spawnHelper: fakeSpawn(helpers),
      emit: (userId, event) => events.push({ userId, ...event }),
      backend: () => 'portal',
      dataDir: dir,
      keepaliveMs,
    });
  }

  afterEach(() => {
    manager.stopAll();
    rmSync(dir, { recursive: true, force: true });
  });

  test('frames reach the user, and the state goes consent → live', async () => {
    expect(manager.start('u1')).toEqual({ state: 'starting' });
    const helper = helpers[0]!;
    expect(helper.args).toContain('portal');
    expect(helper.args.join(' ')).toContain(join(dir, 'u1.token'));
    // The helper runs with the user's rights: owner-only. (Windows has no POSIX mode bits.)
    if (process.platform !== 'win32') expect(statSync(helper.args[0]!).mode & 0o077).toBe(0);

    helper.status({ state: 'consent' });
    await waitFor(() => expect(manager.stateOf('u1')).toBe('consent'), eventually);

    helper.frame(new Uint8Array([0xff, 0xd8, 1, 2, 3]), 960, 600);
    await waitFor(() => expect(manager.isLive('u1')).toBe(true), eventually);
    const frame = events.find((e) => e.type === 'stream');
    expect(frame?.userId).toBe('u1');
    expect(frame?.data).toMatchObject({ seq: 1, width: 960, height: 600, codec: 'jpeg' });
    expect(frame?.type === 'stream' ? frame.data.key : null).toBeUndefined();
    expect(Buffer.from(frame?.type === 'stream' ? (frame.data.data ?? '') : '', 'base64')).toEqual(
      Buffer.from([0xff, 0xd8, 1, 2, 3]),
    );
    expect(events.filter((e) => e.type === 'state').map((e) => e.data.state)).toEqual([
      'starting',
      'consent',
      'live',
    ]);
  });

  test('a sandbox’s stream names its thread in every event, the user’s own names none', async () => {
    manager.start('u1', { threadId: 't1' });
    manager.start('u2');
    for (const helper of helpers) helper.frame(new Uint8Array([0xff, 0xd8, 1]), 960, 600);
    await waitFor(
      () => expect(manager.isLive('u1') && manager.isLive('u2')).toBe(true),
      eventually,
    );
    manager.stop('u1', 'done');
    const threadsOf = (user: string) => [
      ...new Set(events.filter((e) => e.userId === user).map((e) => e.data.threadId)),
    ];
    expect(threadsOf('u1')).toEqual(['t1']);
    expect(threadsOf('u2')).toEqual([undefined]);
    expect(events.filter((e) => e.userId === 'u1').map((e) => e.type)).toEqual([
      'state',
      'state',
      'stream',
      'state',
    ]);
  });

  test('a second start renews the running stream instead of spawning again', () => {
    manager.start('u1');
    manager.start('u1');
    expect(helpers).toHaveLength(1);
  });

  test('a stream nobody renews stops and kills the helper', async () => {
    manager = managerKeeping(60);
    manager.start('u1');
    await waitFor(() => expect(helpers[0]!.killed()).toBe(true), eventually);
    expect(manager.stateOf('u1')).toBe('stopped');
    expect(events.at(-1)?.data).toMatchObject({ state: 'stopped' });
  });

  test('the helper’s reason is reported when it stops on its own', async () => {
    manager.start('u1');
    helpers[0]!.status({ state: 'stopped', reason: 'screen sharing was refused on the desktop' });
    helpers[0]!.exit(0);
    await waitFor(
      () =>
        expect(events.at(-1)?.data).toMatchObject({
          state: 'stopped',
          reason: 'screen sharing was refused on the desktop',
        }),
      eventually,
    );
  });

  test('without a screen it answers unavailable and spawns nothing', () => {
    const headless = new DesktopStreamManager({
      spawnHelper: fakeSpawn(helpers),
      emit: (userId, event) => events.push({ userId, ...event }),
      backend: () => null,
      dataDir: dir,
    });
    expect(headless.start('u1').state).toBe('unavailable');
    expect(helpers).toHaveLength(0);
  });

  test('the backend follows the session', () => {
    expect(desktopStreamBackend('linux', { WAYLAND_DISPLAY: 'wayland-0' })).toBe('portal');
    expect(desktopStreamBackend('linux', { DISPLAY: ':0' })).toBe('x11');
    expect(desktopStreamBackend('linux', {})).toBeNull();
    expect(desktopStreamBackend('darwin', { DISPLAY: ':0' })).toBeNull();
  });

  test('video frames carry their codec and whether each is a keyframe', async () => {
    manager.start('u1');
    expect(helpers[0]!.args.join(' ')).toContain('--codec auto');
    helpers[0]!.frame(new Uint8Array([0, 0, 0, 1, 0x67]), 1280, 800, 1);
    helpers[0]!.frame(new Uint8Array([0, 0, 0, 1, 0x41]), 1280, 800, 2);
    const streamed = () => events.flatMap((e) => (e.type === 'stream' ? [e.data] : []));
    await waitFor(() => expect(streamed()).toHaveLength(2), eventually);
    const frames = streamed();
    expect(frames.map((f) => [f.seq, f.codec, f.key])).toEqual([
      [1, 'h264', true],
      [2, 'h264', false],
    ]);
  });

  test('a browser without video decoding restarts the stream as JPEG', () => {
    manager.start('u1', { video: true });
    manager.start('u1', { video: false });
    expect(helpers).toHaveLength(2);
    expect(helpers[0]!.killed()).toBe(true);
    expect(helpers[1]!.args.join(' ')).toContain('--codec jpeg');
    // It stays JPEG: a browser that decodes video does not switch it back.
    manager.start('u1', { video: true });
    expect(helpers).toHaveLength(2);
  });

  test('the quality decides the frame rate, size and bitrate, and another one restarts the stream', () => {
    manager.start('u1');
    expect(helpers[0]!.args.join(' ')).toContain('--fps 5 --width 1280 --max-kbps 2500');
    manager.start('u1', { quality: 'high' });
    expect(helpers).toHaveLength(2);
    expect(helpers[0]!.killed()).toBe(true);
    const high = helpers[1]!.args.join(' ');
    expect(high).toContain('--fps 30 --width 1920 --max-kbps 8000');
    expect(high).toContain('--jpeg-fps 10 --jpeg-width 1280 --quality 70');
    // The same quality again is a renewal.
    manager.start('u1', { quality: 'high' });
    expect(helpers).toHaveLength(2);
  });

  test('one window: its own restore token, and another source restarts the stream', () => {
    manager.start('u1', { source: 'window' });
    expect(helpers[0]!.args.join(' ')).toContain('--source window');
    expect(helpers[0]!.args.join(' ')).toContain(join(dir, 'u1.window.token'));
    // Renewing with the same source keeps the stream.
    manager.start('u1', { source: 'window' });
    expect(helpers).toHaveLength(1);

    manager.start('u1', { source: 'screen' });
    expect(helpers).toHaveLength(2);
    expect(helpers[0]!.killed()).toBe(true);
    expect(helpers[1]!.args.join(' ')).toContain('--source screen');
    expect(helpers[1]!.args.join(' ')).toContain(join(dir, 'u1.token'));
  });

  test('regression: a live view that follows the agent app shows that app window, never the whole screen', () => {
    // The agent captured one app's window (its restore token is saved per app),
    // but the live view streamed the whole screen, so it showed another app.
    manager.start('u1', { source: 'window', app: 'Electron' });
    expect(helpers[0]!.args.join(' ')).toContain('--source window');
    expect(helpers[0]!.args.join(' ')).toContain(join(dir, 'u1.app-electron.token'));
    // Renewing for the same app keeps the stream.
    manager.start('u1', { source: 'window', app: 'Electron' });
    expect(helpers).toHaveLength(1);

    // The agent moves to another app: the stream follows it.
    manager.start('u1', { source: 'window', app: 'gnome-calculator' });
    expect(helpers).toHaveLength(2);
    expect(helpers[0]!.killed()).toBe(true);
    expect(helpers[1]!.args.join(' ')).toContain(join(dir, 'u1.app-gnome-calculator.token'));

    // A window the user picks stops following it, with its own token.
    manager.start('u1', { source: 'window' });
    expect(helpers).toHaveLength(3);
    expect(helpers[2]!.args.join(' ')).toContain(join(dir, 'u1.window.token'));
  });

  test('an app means nothing for the whole screen', () => {
    manager.start('u1', { source: 'screen', app: 'Electron' });
    expect(helpers[0]!.args.join(' ')).toContain(join(dir, 'u1.token'));
  });

  test('picking another window forgets the window token and restarts', () => {
    const windowToken = join(dir, 'u1.window.token');
    const screenToken = join(dir, 'u1.token');
    manager.start('u1', { source: 'window' });
    writeFileSync(windowToken, 'restore-window');
    writeFileSync(screenToken, 'restore-screen');

    manager.start('u1', { source: 'window', pick: true });
    expect(helpers).toHaveLength(2);
    expect(helpers[0]!.killed()).toBe(true);
    expect(existsSync(windowToken)).toBe(false);
    // The screen's consent is kept.
    expect(existsSync(screenToken)).toBe(true);

    // `pick` means nothing for the whole screen.
    manager.start('u1', { source: 'screen', pick: true });
    manager.start('u1', { source: 'screen', pick: true });
    expect(helpers).toHaveLength(3);
    expect(existsSync(screenToken)).toBe(true);
  });

  test('a frame of an unknown kind stops the stream', async () => {
    manager.start('u1');
    helpers[0]!.frame(new Uint8Array([1]), 10, 10, 9);
    await waitFor(() => expect(manager.stateOf('u1')).toBe('stopped'), eventually);
  });
});

describe('the Python of the capture helper', () => {
  test('is the system one, whatever `PATH` puts first', () => {
    const dir = mkdtempSync(join(tmpdir(), 'capture-python-'));
    const system = join(dir, 'python3');
    try {
      expect(capturePython(system)).toBe('python3');
      writeFileSync(system, '');
      expect(capturePython(system)).toBe(system);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
