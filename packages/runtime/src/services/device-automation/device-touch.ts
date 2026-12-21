/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: infrastructure
 * @domain depends: device-adb
 *
 * Live touch for the Device panel: the finger follows the mouse while it is
 * held, instead of a tap or a straight swipe replayed after it is let go.
 *
 * Each device keeps one session, so a gesture costs no process start:
 *
 * - An emulator (`emulator-<port>`) gets its console (`event send` on
 *   127.0.0.1:<port>): multi-touch events in the touch screen's raw axes, so a
 *   pinch has two fingers. The raw axes are the screen's natural orientation
 *   scaled to 0..32767, so each gesture reads the screen's orientation first.
 * - A phone, or an emulator whose console refused us, gets one `adb shell` fed
 *   `input motionevent` lines: one finger, in the screen's pixels as shown.
 *
 * A wheel turn is `input mouse scroll` on the shell for both. Writing to
 * `/dev/input` directly is not an option: SELinux denies it to the shell user.
 *
 * Operations of one device run one after another; a request resolves once its
 * operations ran, so the panel (one request in flight) merges the moves that
 * pile up meanwhile and the finger never lags further behind than one request.
 */

import {
  coalesceTouchOps,
  type DeviceTouchOp,
  type DeviceTouchPoint,
} from '@funny/shared/device-touch';
import { ResultAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { type DeviceToolError, resolveAdbBinary, runAdb } from './device-adb.js';
import {
  emulatorConsolePort,
  type LineChannel,
  lineWaiter,
  openEmulatorConsole,
  withTimeout,
} from './emulator-console.js';

const NS = 'device-touch';
/** A session with no operation for this long closes its console and shell. */
const IDLE_CLOSE_MS = 60_000;
/** The touch screen's raw axes run from 0 to this, whatever the screen's size. */
const RAW_AXIS_MAX = 32_767;
/** What a finger presses with; any value above 0 is a touch. */
const PRESSURE = 512;
const SHELL_MARK = '@@funny-touch';

/** The screen as shown, and how it is turned from its natural orientation (0–3, quarter turns). */
export interface TouchViewport {
  orientation: 0 | 1 | 2 | 3;
  /** In the current orientation, as `logicalFrame` reports it. */
  width: number;
  height: number;
}

/** The internal display's viewport from `dumpsys input`, or null when it has none. */
export function parseTouchViewport(text: string): TouchViewport | null {
  const match =
    /Viewport INTERNAL: displayId=0\b[^\n]*?orientation=([0-3])\b[^\n]*?deviceSize=\[(\d+), (\d+)\]/.exec(
      text,
    );
  if (!match) return null;
  const width = Number(match[2]);
  const height = Number(match[3]);
  if (!width || !height) return null;
  // SAFETY: the pattern only matches one digit from 0 to 3 for the orientation.
  return { orientation: Number(match[1]) as TouchViewport['orientation'], width, height };
}

function scaleAxis(value: number, size: number): number {
  const ratio = Math.max(0, Math.min(1, value / size));
  return Math.round(ratio * RAW_AXIS_MAX);
}

/**
 * A point on the screen as shown, in the touch screen's raw axes: undo the
 * rotation Android applies to a touch (its natural orientation) and scale.
 */
export function toRawTouch(point: DeviceTouchPoint, viewport: TouchViewport): DeviceTouchPoint {
  const turned = viewport.orientation % 2 === 1;
  const naturalWidth = turned ? viewport.height : viewport.width;
  const naturalHeight = turned ? viewport.width : viewport.height;
  let x = point.x;
  let y = point.y;
  if (viewport.orientation === 1) {
    x = naturalWidth - point.y;
    y = point.x;
  } else if (viewport.orientation === 2) {
    x = naturalWidth - point.x;
    y = naturalHeight - point.y;
  } else if (viewport.orientation === 3) {
    x = point.y;
    y = naturalHeight - point.x;
  }
  return { x: scaleAxis(x, naturalWidth), y: scaleAxis(y, naturalHeight) };
}

/** An operation of fingers on the screen (not a wheel turn). */
type FingerOp = Extract<DeviceTouchOp, { kind: 'down' | 'move' | 'up' }>;

/** The fingers of the gesture in progress on the console. */
interface ConsoleGesture {
  fingers: number;
  nextTrackingId: number;
}

const SYN = 'EV_SYN:0:0';
const slot = (index: number) => `EV_ABS:ABS_MT_SLOT:${index}`;
const position = (raw: DeviceTouchPoint) =>
  `EV_ABS:ABS_MT_POSITION_X:${raw.x} EV_ABS:ABS_MT_POSITION_Y:${raw.y}`;

/** The console line that lifts every finger of the gesture, or null when none is down. */
function consoleLift(gesture: ConsoleGesture): string | null {
  if (gesture.fingers === 0) return null;
  const events: string[] = [];
  for (let i = 0; i < gesture.fingers; i++) events.push(slot(i), 'EV_ABS:ABS_MT_TRACKING_ID:-1');
  gesture.fingers = 0;
  return `event send ${events.join(' ')} EV_KEY:BTN_TOUCH:0 ${SYN}`;
}

/**
 * The console lines for one operation (raw points already mapped), updating the
 * gesture. A `down` while fingers are down lifts them first (a lost `up`); a
 * `move` moves only the fingers that are down.
 */
export function consoleTouchLines(
  op: FingerOp,
  raw: readonly DeviceTouchPoint[],
  gesture: ConsoleGesture,
): string[] {
  if (op.kind === 'up') {
    const lift = consoleLift(gesture);
    return lift ? [lift] : [];
  }
  if (op.kind === 'down') {
    const lines: string[] = [];
    const lift = consoleLift(gesture);
    if (lift) lines.push(lift);
    const events: string[] = [];
    raw.forEach((point, i) => {
      events.push(
        slot(i),
        `EV_ABS:ABS_MT_TRACKING_ID:${gesture.nextTrackingId++ % 65_535}`,
        position(point),
        `EV_ABS:ABS_MT_PRESSURE:${PRESSURE}`,
      );
    });
    gesture.fingers = raw.length;
    lines.push(`event send ${events.join(' ')} EV_KEY:BTN_TOUCH:1 ${SYN}`);
    return lines;
  }
  if (gesture.fingers === 0) return [];
  const events: string[] = [];
  raw.slice(0, gesture.fingers).forEach((point, i) => events.push(slot(i), position(point)));
  return [`event send ${events.join(' ')} ${SYN}`];
}

/** The shell line for one finger, or null for a move with no finger down. */
export function shellTouchLine(op: FingerOp, last: DeviceTouchPoint | null): string | null {
  if (op.kind === 'up') return last ? `input motionevent UP ${last.x} ${last.y}` : null;
  const [point] = op.points;
  if (op.kind === 'move' && !last) return null;
  return `input motionevent ${op.kind === 'down' ? 'DOWN' : 'MOVE'} ${point.x} ${point.y}`;
}

/** A wheel turn as `input mouse scroll` (Android's vertical axis is positive upward). */
export function shellScrollLine(op: Extract<DeviceTouchOp, { kind: 'scroll' }>): string | null {
  if (op.dx === 0 && op.dy === 0) return null;
  const axes: string[] = [];
  if (op.dy !== 0) axes.push(`--axis VSCROLL,${-op.dy}`);
  if (op.dx !== 0) axes.push(`--axis HSCROLL,${op.dx}`);
  return `input mouse scroll ${op.x} ${op.y} ${axes.join(' ')}`;
}

/** One `adb shell` that runs a line and prints a mark with its exit code. */
function openAdbShell(serial: string): LineChannel {
  const adb = resolveAdbBinary();
  if (!adb) throw new Error('Android platform-tools (adb) not found in PATH or ANDROID_HOME.');
  const proc = Bun.spawn([adb, '-s', serial, 'shell'], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'ignore',
  });
  const waiter = lineWaiter();
  let closed = false;
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) waiter.push(decoder.decode(chunk, { stream: true }));
    closed = true;
  })().catch(() => {
    closed = true;
  });
  void proc.exited.then(() => {
    closed = true;
  });
  const marked = async () => {
    for (;;) {
      const line = await waiter.next();
      if (!line.startsWith(SHELL_MARK)) continue;
      const code = line.slice(SHELL_MARK.length).trim();
      if (code !== '0') throw new Error(`adb shell: input exited with ${code}`);
      return;
    }
  };
  return {
    get closed() {
      return closed;
    },
    async run(line) {
      if (closed) throw new Error('adb shell is closed');
      proc.stdin.write(`${line} >/dev/null 2>&1; echo "${SHELL_MARK} $?"\n`);
      proc.stdin.flush();
      await withTimeout(marked(), 'adb shell');
    },
    close() {
      closed = true;
      try {
        proc.stdin.end();
      } catch {
        // The shell already ended.
      }
      proc.kill();
    },
  };
}

async function readTouchViewport(serial: string): Promise<TouchViewport | null> {
  const out = await runAdb(['shell', "dumpsys input | grep 'Viewport INTERNAL: displayId=0'"], {
    serial,
    timeoutMs: 5_000,
  });
  return out.isOk() ? parseTouchViewport(out.value) : null;
}

export interface DeviceTouchDeps {
  openConsole?: (port: number) => Promise<LineChannel>;
  openShell?: (serial: string) => LineChannel;
  readViewport?: (serial: string) => Promise<TouchViewport | null>;
  idleCloseMs?: number;
}

class TouchFailure extends Error {
  constructor(
    readonly code: DeviceToolError['code'],
    message: string,
  ) {
    super(message);
  }
}

/** One device's channels and the gesture in progress on them. */
class TouchSession {
  private console: LineChannel | null = null;
  /** The console was tried and refused: this session uses the shell alone. */
  private consoleRefused = false;
  private shell: LineChannel | null = null;
  private viewport: TouchViewport | null = null;
  private readonly gesture: ConsoleGesture = { fingers: 0, nextTrackingId: 1 };
  private lastShellPoint: DeviceTouchPoint | null = null;

  constructor(
    private readonly serial: string,
    private readonly deps: Required<DeviceTouchDeps>,
  ) {}

  private async consoleChannel(): Promise<LineChannel | null> {
    if (this.console && !this.console.closed) return this.console;
    this.console = null;
    const port = emulatorConsolePort(this.serial);
    if (port === null || this.consoleRefused) return null;
    try {
      this.console = await this.deps.openConsole(port);
      log.info('Device touch: emulator console open', { namespace: NS, serial: this.serial });
      return this.console;
    } catch (error) {
      this.consoleRefused = true;
      log.warn('Device touch: emulator console refused, one finger through adb shell', {
        namespace: NS,
        serial: this.serial,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private shellChannel(): LineChannel {
    if (!this.shell || this.shell.closed) this.shell = this.deps.openShell(this.serial);
    return this.shell;
  }

  async run(op: DeviceTouchOp): Promise<void> {
    if (op.kind === 'scroll') {
      const line = shellScrollLine(op);
      if (line) await this.shellChannel().run(line);
      return;
    }
    const emulator = await this.consoleChannel();
    if (emulator) await this.runOnConsole(emulator, op);
    else await this.runOnShell(op);
  }

  /** Fingers on the emulator's touch screen, in its raw axes. */
  private async runOnConsole(emulator: LineChannel, op: FingerOp): Promise<void> {
    // The screen may have turned since the last gesture.
    if (op.kind === 'down' || !this.viewport) {
      this.viewport = (await this.deps.readViewport(this.serial)) ?? this.viewport;
    }
    const viewport = this.viewport;
    if (!viewport) throw new TouchFailure('command-failed', 'Could not read the screen size.');
    const raw = op.kind === 'up' ? [] : op.points.map((point) => toRawTouch(point, viewport));
    for (const line of consoleTouchLines(op, raw, this.gesture)) await emulator.run(line);
  }

  /** One finger through `input motionevent`, in the screen's pixels. */
  private async runOnShell(op: FingerOp): Promise<void> {
    if (op.kind !== 'up' && op.points.length > 1) {
      throw new TouchFailure(
        'invalid-arguments',
        'A pinch needs two fingers, which only an emulator can take.',
      );
    }
    const line = shellTouchLine(op, this.lastShellPoint);
    this.lastShellPoint = op.kind === 'up' ? null : op.points[0];
    if (line) await this.shellChannel().run(line);
  }

  close(): void {
    this.console?.close();
    this.shell?.close();
    this.console = null;
    this.shell = null;
  }
}

interface SessionEntry {
  session: TouchSession;
  tail: Promise<void>;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

export class DeviceTouchManager {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly deps: Required<DeviceTouchDeps>;

  constructor(deps: DeviceTouchDeps = {}) {
    this.deps = {
      openConsole: deps.openConsole ?? openEmulatorConsole,
      openShell: deps.openShell ?? openAdbShell,
      readViewport: deps.readViewport ?? readTouchViewport,
      idleCloseMs: deps.idleCloseMs ?? IDLE_CLOSE_MS,
    };
  }

  private entry(serial: string): SessionEntry {
    let entry = this.sessions.get(serial);
    if (!entry) {
      entry = {
        session: new TouchSession(serial, this.deps),
        tail: Promise.resolve(),
        idleTimer: null,
      };
      this.sessions.set(serial, entry);
    }
    return entry;
  }

  private scheduleIdleClose(serial: string, entry: SessionEntry): void {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
      if (this.sessions.get(serial) !== entry) return;
      this.sessions.delete(serial);
      entry.session.close();
    }, this.deps.idleCloseMs);
    entry.idleTimer.unref?.();
  }

  /** Play `ops` on the device, after whatever it was already playing. */
  apply(serial: string, ops: readonly DeviceTouchOp[]): ResultAsync<void, DeviceToolError> {
    const entry = this.entry(serial);
    const run = entry.tail.then(async () => {
      for (const op of coalesceTouchOps(ops)) await entry.session.run(op);
    });
    // The next request waits for this one, failed or not.
    entry.tail = run.catch(() => undefined);
    this.scheduleIdleClose(serial, entry);
    metric('device.touch.ops', ops.length, { type: 'sum', unit: '1' });
    return ResultAsync.fromPromise(run, (error): DeviceToolError => {
      if (error instanceof TouchFailure) return { code: error.code, message: error.message };
      // A broken channel is opened again by the next operation.
      entry.session.close();
      const message = error instanceof Error ? error.message : String(error);
      log.warn('Device touch failed', { namespace: NS, serial, error: message });
      return { code: 'command-failed', message };
    });
  }

  /** Close every session (runner shutdown, tests). */
  closeAll(): void {
    for (const entry of this.sessions.values()) {
      if (entry.idleTimer) clearTimeout(entry.idleTimer);
      entry.session.close();
    }
    this.sessions.clear();
  }
}

export const deviceTouch = new DeviceTouchManager();
