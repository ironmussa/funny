/**
 * @domain subdomain: Device Automation
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 * @domain depends: device-adb, WSBroker
 *
 * The live video of an Android device's screen for the Device panel.
 *
 * A capture per frame (device-screen.ts) costs the device about 0.25 s, so it
 * tops out near 4 frames a second. Here the device's own encoder does the work:
 * `screenrecord --output-format=h264 -` writes an H.264 stream to adb's
 * stdout at the rate the screen changes (50 to 60 frames a second on an
 * emulator), a few kilobytes per frame. The runner cuts that stream into access
 * units and sends each one to the runner owner's browsers
 * (`device-session:stream`), which decode it with WebCodecs.
 *
 * One stream per user and device, started and kept alive by the panel
 * (`POST /api/device/stream`): a stream nobody renewed for KEEPALIVE_MS stops,
 * so a closed tab never leaves the device recording.
 *
 * `screenrecord` sends a keyframe when it starts and then one only every ten
 * seconds of motion, so a browser that needs one (it joined late, or lost a
 * frame) asks for a `fresh` start, which starts the recorder again. The
 * recorder also ends by itself after three minutes (its default time limit,
 * kept so a recorder whose adb connection died cannot outlive it for long);
 * the stream starts the next one at once.
 */

import type { DeviceStreamState, StreamQuality, WSDeviceStreamFrameData } from '@funny/shared';
import { DEFAULT_STREAM_QUALITY } from '@funny/shared/stream-quality';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { DEVICE_STREAM_PROFILES } from '../stream-profiles.js';
import { wsBroker } from '../ws-broker.js';
import { resolveAdbBinary, runAdb } from './device-adb.js';

const NS = 'device-stream';
const KEEPALIVE_MS = 20_000;
/**
 * A frame is sent when the next one starts, or after this long with no more
 * bytes: the last frame of a motion has no next one to end it.
 */
const IDLE_FLUSH_MS = 30;
/** An access unit larger than this is a broken stream, not a frame. */
const MAX_UNIT_BYTES = 2 * 1024 * 1024;
/** A `fresh` start sooner than this after the last one is a renewal: its keyframe is on its way. */
const FRESH_MIN_AGE_MS = 1_500;
/** Recorders in a row that sent no frame before the device is taken as unable to stream. */
const MAX_EMPTY_RUNS = 2;

const NAL_SLICE = 1;
const NAL_IDR_SLICE = 5;
const NAL_SEI = 6;
const NAL_ACCESS_UNIT_DELIMITER = 9;

/** A size in pixels: a device's screen, or the video made of it. */
interface ScreenSize {
  width: number;
  height: number;
}

/** One H.264 access unit (a frame) in Annex B. */
export interface AccessUnit {
  bytes: Uint8Array;
  /** It holds an IDR slice: decodable without the frames before it. */
  key: boolean;
}

function joined(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

const byteAt = (buf: Uint8Array, i: number) => buf[i] ?? 0;

/** Whether a start code (00 00 01) is at `i`. */
function isStartCode(buf: Uint8Array, i: number): boolean {
  return byteAt(buf, i) === 0 && byteAt(buf, i + 1) === 0 && byteAt(buf, i + 2) === 1;
}

/** What the splitter reads of a NAL unit. */
interface NalHead {
  /** Where its start code begins (a four-byte one, 00 00 00 01, belongs to it). */
  start: number;
  /** It carries picture data. */
  slice: boolean;
  /** It is an IDR slice. */
  key: boolean;
  /**
   * After a slice, it belongs to the next unit: a parameter set, SEI or
   * delimiter, or a slice that begins a picture (`first_mb_in_slice` 0, the
   * slice header's first bit).
   */
  opensUnit: boolean;
}

/** The NAL unit whose start code is at `i`. */
function nalHead(buf: Uint8Array, i: number): NalHead {
  const type = byteAt(buf, i + 3) & 0x1f;
  const slice = type === NAL_SLICE || type === NAL_IDR_SLICE;
  return {
    start: i > 0 && byteAt(buf, i - 1) === 0 ? i - 1 : i,
    slice,
    key: type === NAL_IDR_SLICE,
    opensUnit: slice
      ? (byteAt(buf, i + 4) & 0x80) !== 0
      : type >= NAL_SEI && type <= NAL_ACCESS_UNIT_DELIMITER,
  };
}

/**
 * Cuts an Annex B byte stream into access units.
 *
 * A unit ends where the next one starts: at a parameter set, SEI or delimiter
 * that follows a slice, or at a slice that begins a picture
 * (`first_mb_in_slice` 0, the slice header's first bit). The stream's last unit
 * has nothing after it, so the caller ends it with `flush()` once the bytes
 * stop coming.
 */
export class AccessUnitSplitter {
  private buf: Uint8Array = new Uint8Array(0);
  /** Where the search for the next start code goes on. */
  private scan = 0;
  /** NAL units of the unit being read. */
  private nals = 0;
  private hasSlice = false;
  private key = false;
  private emitted = 0;
  private damaged = false;

  /**
   * Whether bytes were lost since the last call: a unit flushed before it was
   * whole, or a unit too large to be one. The frames after it cannot be
   * decoded until a keyframe.
   */
  takeDamaged(): boolean {
    const damaged = this.damaged;
    this.damaged = false;
    return damaged;
  }

  private startUnit(from: number): void {
    this.buf = this.buf.subarray(from);
    this.nals = 0;
    this.hasSlice = false;
    this.key = false;
  }

  /**
   * End the unit being read where `nal` starts, when `nal` belongs to the next
   * one. Answers how many bytes left the front of the buffer.
   */
  private cutBefore(nal: NalHead, units: AccessUnit[]): number {
    if (this.nals === 0) {
      if (nal.start === 0) return 0;
      // Bytes before a unit's first start code are the rest of a unit already flushed.
      if (this.emitted > 0) this.damaged = true;
    } else if (this.hasSlice && nal.opensUnit) {
      units.push({ bytes: this.buf.slice(0, nal.start), key: this.key });
      this.emitted += 1;
    } else {
      return 0;
    }
    this.startUnit(nal.start);
    return nal.start;
  }

  /** The units `chunk` completed. */
  push(chunk: Uint8Array): AccessUnit[] {
    this.buf = joined(this.buf, chunk);
    const units: AccessUnit[] = [];
    let i = this.scan;
    // A start code, the NAL header and the byte after it must all be here.
    while (i + 4 < this.buf.length) {
      if (!isStartCode(this.buf, i)) {
        i += 1;
        continue;
      }
      const nal = nalHead(this.buf, i);
      i -= this.cutBefore(nal, units);
      this.nals += 1;
      this.hasSlice ||= nal.slice;
      this.key ||= nal.key;
      i += 3;
    }
    this.scan = i;
    if (this.buf.length > MAX_UNIT_BYTES) {
      this.damaged = true;
      this.scan = 0;
      this.startUnit(this.buf.length);
    }
    return units;
  }

  /** The unit being read, when it has a picture: the stream went quiet, so it is whole. */
  flush(): AccessUnit | null {
    if (!this.hasSlice) return null;
    const unit: AccessUnit = { bytes: this.buf.slice(), key: this.key };
    this.emitted += 1;
    this.scan = 0;
    this.startUnit(this.buf.length);
    return unit;
  }
}

/** The video's size for a screen: at most `maxWidth` wide, both sides multiples of 8 (what encoders take). */
export function streamVideoSize(device: ScreenSize, maxWidth: number): ScreenSize {
  const width = Math.max(8, Math.floor(Math.min(maxWidth, device.width) / 8) * 8);
  const height = Math.max(8, Math.round((width * device.height) / device.width / 8) * 8);
  return { width, height };
}

/** The screen's size as it is turned now, from `dumpsys window displays` (`cur=1080x2400`). */
export function parseDisplaySize(dumpsys: string): ScreenSize | null {
  const match = /\bcur=(\d+)x(\d+)/.exec(dumpsys);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

async function currentDisplaySize(serial: string) {
  const out = await runAdb(['shell', 'dumpsys', 'window', 'displays'], {
    serial,
    timeoutMs: 5_000,
  });
  return out.isOk() ? parseDisplaySize(out.value) : null;
}

export interface RecorderProcess {
  stdout: ReadableStream<Uint8Array>;
  kill(): void;
}

function spawnRecorder(serial: string, video: VideoSettings): RecorderProcess | null {
  const adb = resolveAdbBinary();
  if (!adb) return null;
  const proc = Bun.spawn(
    [
      adb,
      '-s',
      serial,
      'exec-out',
      'screenrecord',
      '--output-format=h264',
      '--size',
      `${video.width}x${video.height}`,
      '--bit-rate',
      String(video.bitsPerSecond),
      '-',
    ],
    { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' },
  );
  return { stdout: proc.stdout, kill: () => proc.kill() };
}

/** What the stream tells the user's browsers. */
export type DeviceStreamEvent =
  | { type: 'stream'; data: WSDeviceStreamFrameData }
  | { type: 'state'; serial: string; state: DeviceStreamState; reason?: string };

function defaultEmit(userId: string, event: DeviceStreamEvent): void {
  if (event.type === 'stream') {
    wsBroker.emitToUser(userId, { type: 'device-session:stream', threadId: '', data: event.data });
    return;
  }
  const { serial, state, reason } = event;
  wsBroker.emitToUser(userId, {
    type: 'device-session:stream-state',
    threadId: '',
    data: { serial, state, reason, at: Date.now() },
  });
}

export interface DeviceStreamDeps {
  /** Start the device's recorder, or null without adb (tests replace it with a fake). */
  spawn?: (serial: string, video: VideoSettings) => RecorderProcess | null;
  displaySize?: (serial: string) => Promise<ScreenSize | null>;
  emit?: (userId: string, event: DeviceStreamEvent) => void;
  keepaliveMs?: number;
  idleFlushMs?: number;
  freshMinAgeMs?: number;
}

export interface DeviceStreamStartOptions {
  serial: string;
  /** How sharp the video is (`stream-profiles.ts`); another level starts the recorder again. */
  quality?: StreamQuality;
  /** The browser needs a keyframe: start the recorder again even when it runs. */
  fresh?: boolean;
}

/** The state after a `start`, with the sizes the panel maps taps with. */
export interface DeviceStreamStartResult {
  state: DeviceStreamState;
  reason?: string;
  /** The video's size. */
  width?: number;
  height?: number;
  /** The device screen's size in its own pixels, as it is turned now. */
  deviceWidth?: number;
  deviceHeight?: number;
}

/** The video a recorder makes: its size and its bitrate ceiling. */
interface VideoSettings extends ScreenSize {
  bitsPerSecond: number;
}

/** The device's screen and the video made of it. */
interface StreamSizes {
  device: ScreenSize;
  video: VideoSettings;
}

interface Stream extends StreamSizes {
  userId: string;
  serial: string;
  seq: number;
  startedAt: number;
  renewedAt: number;
  /** Recorders in a row that ended without a frame. */
  emptyRuns: number;
  frames: number;
  proc: RecorderProcess | null;
  watchdog: ReturnType<typeof setInterval> | null;
  stopped: boolean;
}

const sameSize = (a: ScreenSize, b: ScreenSize) => a.width === b.width && a.height === b.height;

function sameSizes(a: StreamSizes, b: StreamSizes): boolean {
  return (
    sameSize(a.device, b.device) &&
    sameSize(a.video, b.video) &&
    a.video.bitsPerSecond === b.video.bitsPerSecond
  );
}

function newStream(userId: string, serial: string, sizes: StreamSizes): Stream {
  const now = Date.now();
  return {
    userId,
    serial,
    ...sizes,
    seq: 0,
    startedAt: now,
    renewedAt: now,
    emptyRuns: 0,
    frames: 0,
    proc: null,
    watchdog: null,
    stopped: false,
  };
}

/** A user's stream of one device. */
function streamKey(userId: string, serial: string): string {
  return `${userId}\u0000${serial}`;
}

export class DeviceStreamManager {
  private readonly streams = new Map<string, Stream>();
  private readonly spawn: NonNullable<DeviceStreamDeps['spawn']>;
  private readonly displaySize: NonNullable<DeviceStreamDeps['displaySize']>;
  private readonly emit: NonNullable<DeviceStreamDeps['emit']>;
  private readonly keepaliveMs: number;
  private readonly idleFlushMs: number;
  private readonly freshMinAgeMs: number;

  constructor(deps: DeviceStreamDeps = {}) {
    this.spawn = deps.spawn ?? spawnRecorder;
    this.displaySize = deps.displaySize ?? currentDisplaySize;
    this.emit = deps.emit ?? defaultEmit;
    this.keepaliveMs = deps.keepaliveMs ?? KEEPALIVE_MS;
    this.idleFlushMs = deps.idleFlushMs ?? IDLE_FLUSH_MS;
    this.freshMinAgeMs = deps.freshMinAgeMs ?? FRESH_MIN_AGE_MS;
  }

  /** Start the user's stream of a device, or renew the one that runs. */
  async start(userId: string, options: DeviceStreamStartOptions): Promise<DeviceStreamStartResult> {
    const { serial } = options;
    const device = await this.displaySize(serial);
    if (!device) {
      return { state: 'unavailable', reason: 'The device did not report its screen size.' };
    }
    const profile = DEVICE_STREAM_PROFILES[options.quality ?? DEFAULT_STREAM_QUALITY].video;
    const video: VideoSettings = {
      ...streamVideoSize(device, profile.maxWidth),
      bitsPerSecond: profile.bitsPerSecond,
    };
    const sizes = {
      width: video.width,
      height: video.height,
      deviceWidth: device.width,
      deviceHeight: device.height,
    };
    const key = streamKey(userId, serial);
    const running = this.streams.get(key);
    if (running && this.renew(running, { device, video }, options.fresh === true)) {
      return { state: 'live', ...sizes };
    }
    const stream = newStream(userId, serial, { device, video });
    if (!this.record(stream)) {
      return { state: 'unavailable', reason: 'Android platform-tools (adb) not found.' };
    }
    this.streams.set(key, stream);
    stream.watchdog = setInterval(
      () => {
        if (Date.now() - stream.renewedAt > this.keepaliveMs) this.stop(userId, serial);
      },
      Math.max(50, Math.floor(this.keepaliveMs / 4)),
    );
    const quality = options.quality ?? DEFAULT_STREAM_QUALITY;
    metric('device_stream.starts', 1, { unit: '1', type: 'sum', attributes: { quality } });
    log.info('Device stream started', { namespace: NS, userId, serial, quality, ...sizes });
    return { state: 'live', ...sizes };
  }

  /**
   * Keep a running stream for another keepalive when it still shows what is
   * asked for. False ends it: the screen turned, another quality is wanted, or
   * the browser needs a keyframe (and the last start is old enough to have
   * sent its own).
   */
  private renew(running: Stream, wanted: StreamSizes, fresh: boolean): boolean {
    const now = Date.now();
    const keyframeDue = fresh && now - running.startedAt >= this.freshMinAgeMs;
    if (!sameSizes(running, wanted) || keyframeDue) {
      this.end(running);
      return false;
    }
    running.renewedAt = now;
    return true;
  }

  /** Stop the user's stream of a device. */
  stop(userId: string, serial: string): void {
    const stream = this.streams.get(streamKey(userId, serial));
    if (!stream) return;
    this.end(stream);
    this.emit(userId, { type: 'state', serial, state: 'stopped' });
  }

  stopAll(): void {
    for (const stream of [...this.streams.values()]) this.stop(stream.userId, stream.serial);
  }

  private end(stream: Stream): void {
    stream.stopped = true;
    if (stream.watchdog) clearInterval(stream.watchdog);
    stream.watchdog = null;
    stream.proc?.kill();
    stream.proc = null;
    const key = streamKey(stream.userId, stream.serial);
    if (this.streams.get(key) === stream) this.streams.delete(key);
    log.info('Device stream ended', {
      namespace: NS,
      userId: stream.userId,
      serial: stream.serial,
      frames: stream.frames,
      seconds: Math.round((Date.now() - stream.startedAt) / 1000),
    });
  }

  /** Start a recorder for the stream and read it. False without adb. */
  private record(stream: Stream): boolean {
    const proc = this.spawn(stream.serial, stream.video);
    if (!proc) return false;
    stream.proc = proc;
    void this.read(stream, proc);
    return true;
  }

  private send(stream: Stream, unit: AccessUnit): void {
    stream.seq += 1;
    stream.frames += 1;
    this.emit(stream.userId, {
      type: 'stream',
      data: {
        serial: stream.serial,
        seq: stream.seq,
        width: stream.video.width,
        height: stream.video.height,
        at: Date.now(),
        key: unit.key,
        data: Buffer.from(unit.bytes).toString('base64'),
      },
    });
  }

  /** Send the recorder's frames until it ends. Answers how many it sent. */
  private async pump(stream: Stream, proc: RecorderProcess): Promise<number> {
    const splitter = new AccessUnitSplitter();
    let sent = 0;
    const emitUnit = (unit: AccessUnit | null) => {
      if (!unit || stream.stopped || stream.proc !== proc) return;
      sent += 1;
      this.send(stream, unit);
    };
    let idle: ReturnType<typeof setTimeout> | undefined;
    let damaged = false;
    try {
      for await (const chunk of proc.stdout) {
        if (stream.proc !== proc) break;
        clearTimeout(idle);
        const units = splitter.push(chunk);
        // Frames after a damaged one need a keyframe: a new recorder sends it.
        damaged = splitter.takeDamaged();
        if (damaged) break;
        units.forEach(emitUnit);
        idle = setTimeout(() => emitUnit(splitter.flush()), this.idleFlushMs);
      }
    } catch {
      // The recorder was killed or adb lost the device; the caller decides what follows.
    }
    clearTimeout(idle);
    if (!damaged) emitUnit(splitter.flush());
    return sent;
  }

  /** Read one recorder to its end, then start the next one or give the stream up. */
  private async read(stream: Stream, proc: RecorderProcess): Promise<void> {
    const sent = await this.pump(stream, proc);
    if (stream.stopped || stream.proc !== proc) return;
    proc.kill();
    stream.proc = null;
    stream.emptyRuns = sent > 0 ? 0 : stream.emptyRuns + 1;
    if (stream.emptyRuns < MAX_EMPTY_RUNS && this.record(stream)) return;
    // The device is gone, or its encoder does not take this size.
    this.end(stream);
    log.warn('Device stream unavailable', {
      namespace: NS,
      userId: stream.userId,
      serial: stream.serial,
    });
    this.emit(stream.userId, {
      type: 'state',
      serial: stream.serial,
      state: 'unavailable',
      reason: 'The device sent no video.',
    });
  }
}

export const deviceStream = new DeviceStreamManager();
