/**
 * The real `agent-device` daemon under Bun on a pretend Mac: `xcrun` is a script
 * (`helpers/fake-mac`). It proves how sessions, launches, installs and
 * screenshots go. What needs Xcode's test runner (touches, reading the screen)
 * can only be proved on a Mac: here those calls must end in a clear error.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDeviceEngine } from '../../services/device-automation/device-engine.js';
import { createIosEngine } from '../../services/device-automation/ios-engine.js';

const FAKE_MAC = join(import.meta.dir, '../helpers/fake-mac');
const SIMULATOR = 'AAAAAAAA-0000-4000-8000-000000000001';
const IPHONE = '00008130-001A2B3C4D5E6F70';
const APP = 'com.example.fake';

const home = mkdtempSync(join(tmpdir(), 'funny-mac-'));
const pids: number[] = [];
const daemon = createDeviceEngine({
  load: async () => {
    const real = await import('agent-device');
    return {
      ...real,
      ensureDaemon: async (options) => {
        const BUN_OPTIONS = `--preload=${join(FAKE_MAC, 'as-mac.cjs')}`;
        const host = options?.host && {
          ...options.host,
          env: { ...options.host.env, BUN_OPTIONS },
        };
        const connection = await real.ensureDaemon({ ...options, host });
        pids.push(connection.daemon.pid);
        return connection;
      },
    };
  },
  folder: join(home, 'engine'),
  env: { PATH: `${FAKE_MAC}:${process.env.PATH}`, HOME: home },
  adbPath: () => null,
});
const ios = createIosEngine({ connect: (session) => daemon.connect(session) });
const callsOf = (name: string) =>
  readFileSync(join(home, 'calls.log'), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith(`simctl ${name}`));

const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** A blank screen of an iPhone 17 Pro, in its own pixels. */
async function blankScreen(): Promise<Uint8Array> {
  const [width, height] = [1206, 2622];
  const bmp = new Uint8Array(54 + width * 3 * height + (4 - ((width * 3) % 4)) * height);
  const view = new DataView(bmp.buffer);
  bmp.set([0x42, 0x4d]);
  view.setUint32(2, bmp.length, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  return new Bun.Image(bmp).png().bytes();
}

// The client checks the daemon as its own platform does, so this process pretends too.
const platform = Object.getOwnPropertyDescriptor(process, 'platform');

beforeAll(async () => {
  Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
  mkdirSync(join(home, 'Fake.app'));
  writeFileSync(join(home, 'screen.png'), await blankScreen());
});
afterAll(async () => {
  await daemon.stop();
  // It writes its log until it is gone, which would bring the folder back.
  for (let tries = 0; pids.some(isAlive) && tries < 100; tries += 1) await Bun.sleep(50);
  if (platform) Object.defineProperty(process, 'platform', platform);
  rmSync(home, { recursive: true, force: true });
});

// On a real Mac it would find the real Xcode.
test.skipIf(process.platform !== 'linux')(
  'drives a simulator and names an iPhone on a pretend Mac',
  async () => {
    const phones = (await ios.phones())._unsafeUnwrap();
    expect(phones).toEqual([
      {
        serial: IPHONE,
        state: 'device',
        model: expect.stringContaining('iPhone'),
        isEmulator: false,
      },
    ]);

    // The first call opens the session by itself.
    const shot = (await ios.screenshot(SIMULATOR))._unsafeUnwrap();
    expect([shot.width, shot.height]).toEqual([402, 874]);
    const sharp = (await ios.screenshot(SIMULATOR, 2))._unsafeUnwrap();
    expect([sharp.width, sharp.height]).toEqual([402, 874]);
    expect((await new Bun.Image(sharp.png).metadata()).width).toBe(804);

    expect((await ios.install(SIMULATOR, join(home, 'Fake.app'))).isOk()).toBe(true);
    expect((await ios.launch(SIMULATOR, APP)).isOk()).toBe(true);
    expect(ios.openApp(SIMULATOR)).toBe(APP);
    expect(callsOf('launch').at(-1)).toContain(APP);

    // Ending the app ends its session; the next call opens another.
    expect((await ios.stopApp(SIMULATOR, APP)).isOk()).toBe(true);
    expect(callsOf('terminate').at(-1)).toContain(APP);
    expect((await ios.screenshot(SIMULATOR)).isOk()).toBe(true);

    // There is no Xcode here, so its test runner cannot be built.
    const tap = await ios.input(SIMULATOR, { kind: 'tap', at: { x: 10, y: 10 } });
    expect(tap._unsafeUnwrapErr().message).toContain('Xcode');
    await ios.close(SIMULATOR);
  },
  60_000,
);
