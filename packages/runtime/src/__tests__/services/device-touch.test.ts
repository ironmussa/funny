import { afterEach, describe, expect, test } from 'bun:test';

import {
  consoleTouchLines,
  DeviceTouchManager,
  parseTouchViewport,
  shellScrollLine,
  shellTouchLine,
  toRawTouch,
  type TouchViewport,
} from '../../services/device-automation/device-touch';
import {
  emulatorConsolePort,
  type LineChannel,
} from '../../services/device-automation/emulator-console';

const PORTRAIT: TouchViewport = { orientation: 0, width: 1080, height: 2400 };
const raw = (value: number, size: number) => Math.round((value / size) * 32_767);

describe('parseTouchViewport', () => {
  test('reads the internal display’s orientation and size from dumpsys input', () => {
    const line =
      '      Viewport INTERNAL: displayId=0, uniqueId=local:46, port=0, orientation=1, logicalFrame=[0, 0, 2400, 1080], physicalFrame=[0, 0, 2400, 1080], deviceSize=[2400, 1080], isActive=[1]';
    expect(parseTouchViewport(line)).toEqual({ orientation: 1, width: 2400, height: 1080 });
    expect(parseTouchViewport('nothing here')).toBeNull();
  });
});

describe('toRawTouch', () => {
  // A 1080×2400 phone; (300, 200) on the screen as shown, in each orientation.
  test.each([
    [0, 1080, 2400, raw(300, 1080), raw(200, 2400)],
    [1, 2400, 1080, raw(1080 - 200, 1080), raw(300, 2400)],
    [2, 1080, 2400, raw(1080 - 300, 1080), raw(2400 - 200, 2400)],
    [3, 2400, 1080, raw(200, 1080), raw(2400 - 300, 2400)],
  ] as const)('orientation %i maps back to the natural axes', (orientation, w, h, x, y) => {
    expect(toRawTouch({ x: 300, y: 200 }, { orientation, width: w, height: h })).toEqual({ x, y });
  });

  test('a point past the edge stays on the screen', () => {
    expect(toRawTouch({ x: 5_000, y: 0 }, PORTRAIT)).toEqual({ x: 32_767, y: 0 });
  });
});

describe('consoleTouchLines', () => {
  test('a pinch puts two fingers down, moves both and lifts both', () => {
    const gesture = { fingers: 0, nextTrackingId: 1 };
    const two = [
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ];
    const [down] = consoleTouchLines({ kind: 'down', points: two }, two, gesture);
    expect(down).toBe(
      'event send EV_ABS:ABS_MT_SLOT:0 EV_ABS:ABS_MT_TRACKING_ID:1 EV_ABS:ABS_MT_POSITION_X:10 EV_ABS:ABS_MT_POSITION_Y:20 EV_ABS:ABS_MT_PRESSURE:512 EV_ABS:ABS_MT_SLOT:1 EV_ABS:ABS_MT_TRACKING_ID:2 EV_ABS:ABS_MT_POSITION_X:30 EV_ABS:ABS_MT_POSITION_Y:40 EV_ABS:ABS_MT_PRESSURE:512 EV_KEY:BTN_TOUCH:1 EV_SYN:0:0',
    );
    expect(consoleTouchLines({ kind: 'move', points: two }, two, gesture)).toEqual([
      'event send EV_ABS:ABS_MT_SLOT:0 EV_ABS:ABS_MT_POSITION_X:10 EV_ABS:ABS_MT_POSITION_Y:20 EV_ABS:ABS_MT_SLOT:1 EV_ABS:ABS_MT_POSITION_X:30 EV_ABS:ABS_MT_POSITION_Y:40 EV_SYN:0:0',
    ]);
    expect(consoleTouchLines({ kind: 'up' }, [], gesture)).toEqual([
      'event send EV_ABS:ABS_MT_SLOT:0 EV_ABS:ABS_MT_TRACKING_ID:-1 EV_ABS:ABS_MT_SLOT:1 EV_ABS:ABS_MT_TRACKING_ID:-1 EV_KEY:BTN_TOUCH:0 EV_SYN:0:0',
    ]);
    expect(gesture.fingers).toBe(0);
  });

  test('a down while a finger is still down lifts it first; a move with none down sends nothing', () => {
    const gesture = { fingers: 0, nextTrackingId: 1 };
    const one = [{ x: 1, y: 1 }];
    expect(consoleTouchLines({ kind: 'move', points: one }, one, gesture)).toEqual([]);
    consoleTouchLines({ kind: 'down', points: one }, one, gesture);
    const lines = consoleTouchLines({ kind: 'down', points: one }, one, gesture);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('EV_KEY:BTN_TOUCH:0');
    expect(lines[1]).toContain('ABS_MT_TRACKING_ID:2');
  });
});

describe('shell lines', () => {
  test('one finger as input motionevent; the up is where the finger was', () => {
    const down = { kind: 'down' as const, points: [{ x: 5, y: 6 }] };
    expect(shellTouchLine(down, null)).toBe('input motionevent DOWN 5 6');
    expect(shellTouchLine({ kind: 'move', points: [{ x: 7, y: 8 }] }, { x: 5, y: 6 })).toBe(
      'input motionevent MOVE 7 8',
    );
    expect(shellTouchLine({ kind: 'move', points: [{ x: 7, y: 8 }] }, null)).toBeNull();
    expect(shellTouchLine({ kind: 'up' }, { x: 7, y: 8 })).toBe('input motionevent UP 7 8');
  });

  test('a wheel turn down is a negative vertical scroll', () => {
    expect(shellScrollLine({ kind: 'scroll', x: 10, y: 20, dx: 2, dy: 3 })).toBe(
      'input mouse scroll 10 20 --axis VSCROLL,-3 --axis HSCROLL,2',
    );
    expect(shellScrollLine({ kind: 'scroll', x: 10, y: 20, dx: 0, dy: 0 })).toBeNull();
  });
});

test('only an emulator’s serial names a console port', () => {
  expect(emulatorConsolePort('emulator-5556')).toBe(5556);
  expect(emulatorConsolePort('R58M12345')).toBeNull();
});

/** A channel that records its lines, and can be made to fail or answer late. */
function fakeChannel(log: string[], options: { failOn?: string; delayMs?: number } = {}) {
  let closed = false;
  const channel: LineChannel & { closeCount: number } = {
    closeCount: 0,
    get closed() {
      return closed;
    },
    async run(line) {
      if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      if (options.failOn && line.includes(options.failOn)) throw new Error('channel broke');
      log.push(line);
    },
    close() {
      closed = true;
      channel.closeCount++;
    },
  };
  return channel;
}

describe('DeviceTouchManager', () => {
  let manager: DeviceTouchManager;
  afterEach(() => manager?.closeAll());

  test('an emulator plays a pinch on its console, and a wheel turn on its shell', async () => {
    const consoleLines: string[] = [];
    const shellLines: string[] = [];
    manager = new DeviceTouchManager({
      openConsole: async () => fakeChannel(consoleLines),
      openShell: () => fakeChannel(shellLines),
      readViewport: async () => PORTRAIT,
    });
    const two = [
      { x: 540, y: 1200 },
      { x: 540, y: 1200 },
    ];
    const res = await manager.apply('emulator-5554', [
      { kind: 'down', points: two },
      { kind: 'move', points: two },
      { kind: 'up' },
      { kind: 'scroll', x: 540, y: 1200, dx: 0, dy: 1 },
    ]);
    expect(res.isOk()).toBe(true);
    expect(consoleLines).toHaveLength(3);
    expect(consoleLines[0]).toContain(`ABS_MT_POSITION_X:${raw(540, 1080)}`);
    expect(shellLines).toEqual(['input mouse scroll 540 1200 --axis VSCROLL,-1']);
  });

  test('a phone gets one finger on the shell, and refuses a pinch', async () => {
    const shellLines: string[] = [];
    let consoleOpened = false;
    manager = new DeviceTouchManager({
      openConsole: async () => {
        consoleOpened = true;
        return fakeChannel([]);
      },
      openShell: () => fakeChannel(shellLines),
      readViewport: async () => PORTRAIT,
    });
    await manager.apply('R58M12345', [{ kind: 'down', points: [{ x: 1, y: 2 }] }, { kind: 'up' }]);
    expect(shellLines).toEqual(['input motionevent DOWN 1 2', 'input motionevent UP 1 2']);
    expect(consoleOpened).toBe(false);

    const pinch = await manager.apply('R58M12345', [
      {
        kind: 'down',
        points: [
          { x: 1, y: 2 },
          { x: 3, y: 4 },
        ],
      },
    ]);
    expect(pinch.isErr() && pinch.error.code).toBe('invalid-arguments');
  });

  test('an emulator whose console refuses falls back to one finger on the shell', async () => {
    const shellLines: string[] = [];
    manager = new DeviceTouchManager({
      openConsole: async () => {
        throw new Error('auth failed');
      },
      openShell: () => fakeChannel(shellLines),
      readViewport: async () => PORTRAIT,
    });
    await manager.apply('emulator-5554', [{ kind: 'down', points: [{ x: 1, y: 2 }] }]);
    expect(shellLines).toEqual(['input motionevent DOWN 1 2']);
  });

  test('requests of one device run in the order they came, even when the first is slow', async () => {
    const lines: string[] = [];
    manager = new DeviceTouchManager({
      openConsole: async () => fakeChannel([]),
      openShell: () => fakeChannel(lines, { delayMs: 15 }),
      readViewport: async () => PORTRAIT,
    });
    const first = manager.apply('R58', [{ kind: 'down', points: [{ x: 1, y: 1 }] }]);
    const second = manager.apply('R58', [{ kind: 'up' }]);
    await Promise.all([first, second]);
    expect(lines).toEqual(['input motionevent DOWN 1 1', 'input motionevent UP 1 1']);
  });

  test('a broken channel fails its request and is opened again for the next one', async () => {
    const opened: Array<ReturnType<typeof fakeChannel>> = [];
    const lines: string[] = [];
    manager = new DeviceTouchManager({
      openConsole: async () => fakeChannel([]),
      openShell: () => {
        const channel = fakeChannel(lines, { failOn: opened.length === 0 ? 'DOWN' : undefined });
        opened.push(channel);
        return channel;
      },
      readViewport: async () => PORTRAIT,
    });
    const broken = await manager.apply('R58', [{ kind: 'down', points: [{ x: 1, y: 1 }] }]);
    expect(broken.isErr() && broken.error.code).toBe('command-failed');
    expect(opened[0].closeCount).toBe(1);
    const next = await manager.apply('R58', [{ kind: 'down', points: [{ x: 2, y: 2 }] }]);
    expect(next.isOk()).toBe(true);
    expect(opened).toHaveLength(2);
    expect(lines).toEqual(['input motionevent DOWN 2 2']);
  });

  test('a device left alone closes its channels', async () => {
    const shell = fakeChannel([]);
    manager = new DeviceTouchManager({
      openConsole: async () => fakeChannel([]),
      openShell: () => shell,
      readViewport: async () => PORTRAIT,
      idleCloseMs: 20,
    });
    await manager.apply('R58', [{ kind: 'scroll', x: 1, y: 1, dx: 0, dy: 1 }]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(shell.closed).toBe(true);
  });
});
