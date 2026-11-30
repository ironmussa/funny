/**
 * A still picture of one app's window: the helper runs in window mode with a
 * restore token per user and app, the second JPEG frame is saved and the
 * helper stopped, the window picker is reported the first time only, and a
 * refusal, a timeout or a runner without a screen fail without a file.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  captureWindowShot,
  type WindowShotDeps,
} from '../../services/desktop-automation/desktop-window-shot.js';

interface Script {
  /** JPEG payloads the helper sends, in order. */
  frames?: string[];
  /** A `stopped` status line the helper writes, then it exits. */
  stopped?: string;
}

interface Spawned {
  args: string[];
  killed: boolean;
}

/** A helper that plays `script` as soon as it starts. */
function fakeSpawn(script: Script, spawned: Spawned[]): NonNullable<WindowShotDeps['spawnHelper']> {
  return (args) => {
    const record: Spawned = { args, killed: false };
    spawned.push(record);
    let out!: ReadableStreamDefaultController<Uint8Array>;
    let err!: ReadableStreamDefaultController<Uint8Array>;
    let resolveExit!: (code: number) => void;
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
    queueMicrotask(() => {
      for (const text of script.frames ?? []) {
        const payload = new TextEncoder().encode(text);
        const header = new Uint8Array(16);
        const view = new DataView(header.buffer);
        view.setUint32(0, payload.length);
        view.setUint32(4, 360);
        view.setUint32(8, 500);
        view.setUint32(12, 0);
        out.enqueue(new Uint8Array([...header, ...payload]));
      }
      if (script.stopped !== undefined) {
        err.enqueue(
          new TextEncoder().encode(
            `${JSON.stringify({ state: 'stopped', reason: script.stopped })}\n`,
          ),
        );
        exit(0);
      }
    });
    return {
      stdout,
      stderr,
      exited,
      kill: () => {
        record.killed = true;
        exit(143);
      },
    };
  };
}

const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('captureWindowShot', () => {
  let dir: string;
  let outPath: string;
  let spawned: Spawned[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'desktop-window-shot-'));
    outPath = join(dir, 'shot.jpg');
    spawned = [];
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const deps = (script: Script, extra: Partial<WindowShotDeps> = {}): WindowShotDeps => ({
    spawnHelper: fakeSpawn(script, spawned),
    backend: () => 'portal',
    dataDir: dir,
    ...extra,
  });

  test('saves the second frame of the window and stops the helper', async () => {
    const result = await captureWindowShot(
      { userId: 'u1', app: 'gnome-calculator', outPath },
      deps({ frames: ['first', 'second', 'third'] }),
    );

    expect(result.isOk()).toBe(true);
    const shot = result._unsafeUnwrap();
    expect(shot).toMatchObject({ path: outPath, width: 360, height: 500, picked: true });
    expect(readFileSync(outPath, 'utf8')).toBe('second');
    expect(spawned).toHaveLength(1);
    expect(spawned[0].killed).toBe(true);
    const args = spawned[0].args;
    expect(argAfter(args, '--source')).toBe('window');
    expect(argAfter(args, '--codec')).toBe('jpeg');
    expect(argAfter(args, '--token-file')).toBe(join(dir, 'u1.app-gnome-calculator.token'));
  });

  test('keeps one token per app, and reports no picker when the app has one', async () => {
    writeFileSync(join(dir, 'u1.app-gnome-calculator.token'), 'restore');

    const result = await captureWindowShot(
      { userId: 'u1', app: 'gnome-calculator', outPath },
      deps({ frames: ['a', 'b'] }),
    );

    expect(result._unsafeUnwrap().picked).toBe(false);
  });

  test('pick forgets the saved window, so the desktop asks again', async () => {
    const token = join(dir, 'u1.app-gnome-calculator.token');
    writeFileSync(token, 'restore');

    const result = await captureWindowShot(
      { userId: 'u1', app: 'gnome-calculator', outPath, pick: true },
      deps({ frames: ['a', 'b'] }),
    );

    expect(existsSync(token)).toBe(false);
    expect(result._unsafeUnwrap().picked).toBe(true);
  });

  test('a refusal on the desktop is perm-denied, with no file', async () => {
    const result = await captureWindowShot(
      { userId: 'u1', app: 'gnome-calculator', outPath },
      deps({ stopped: 'screen sharing was refused on the desktop' }),
    );

    expect(result.isErr()).toBe(true);
    const error = result._unsafeUnwrapErr();
    expect(error.code).toBe('perm-denied');
    expect(error.message).toContain('screen sharing was refused');
    expect(existsSync(outPath)).toBe(false);
  });

  test('nobody picking the window times out and stops the helper', async () => {
    const result = await captureWindowShot(
      { userId: 'u1', app: 'gnome-calculator', outPath },
      deps({}, { pickTimeoutMs: 30 }),
    );

    expect(result._unsafeUnwrapErr().code).toBe('action-timeout');
    expect(result._unsafeUnwrapErr().message).toContain('pick');
    expect(spawned[0].killed).toBe(true);
    expect(existsSync(outPath)).toBe(false);
  });

  test('a runner without a graphical session does not start the helper', async () => {
    const result = await captureWindowShot(
      { userId: 'u1', app: 'gnome-calculator', outPath },
      deps({ frames: ['a', 'b'] }, { backend: () => null }),
    );

    expect(result._unsafeUnwrapErr().code).toBe('unsupported');
    expect(spawned).toHaveLength(0);
  });
});
