/**
 * @domain subdomain: Desktop Automation
 * @domain subdomain-type: supporting
 * @domain type: application-service
 * @domain layer: application
 * @domain depends: desktop-stream-helper, WSBroker
 *
 * The live desktop stream: while a user's Desktop panel is open, the runner
 * captures that user's screen and sends it to them (`desktop-session:stream`)
 * as H.264 video, one frame per event, or as JPEG frames when the runner has
 * no encoder or the panel's browser cannot decode video, with the stream's state
 * (`desktop-session:stream-state`). One stream per user, started and kept
 * alive by the panel (`POST /api/desktop/stream`): a stream nobody renewed
 * for KEEPALIVE_MS stops, so a closed tab never leaves the screen streaming.
 *
 * The capture runs in a helper process (desktop-stream-helper.ts). On Wayland
 * the desktop asks for consent the first time; the portal's restore token is
 * kept in the data dir (owner-only), so later starts do not ask again.
 *
 * Events go to the runner owner only, like every desktop event (the server
 * relays them to the runner's user).
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

import type {
  DesktopStreamSource,
  DesktopStreamState,
  StreamQuality,
  WSDesktopStreamFrameData,
  WSDesktopStreamStateData,
} from '@funny/shared';
import { parseStoredJson } from '@funny/shared/json-validation';
import { DEFAULT_STREAM_QUALITY } from '@funny/shared/stream-quality';
import { z } from 'zod';

import { DATA_DIR } from '../../lib/data-dir.js';
import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { DESKTOP_STREAM_PROFILES } from '../stream-profiles.js';
import { wsBroker } from '../ws-broker.js';
import {
  DESKTOP_STREAM_HELPER_SOURCE,
  DESKTOP_STREAM_HELPER_VERSION,
} from './desktop-stream-helper.js';

const NS = 'desktop-stream';
const HEADER_BYTES = 16;
/** The helper's frame kinds (its header's fourth word). */
const KIND_JPEG = 0;
const KIND_H264_KEY = 1;
const KIND_H264_DELTA = 2;
/** A frame larger than this is a broken helper, not a screen. */
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const DESKTOP_STREAM_KEEPALIVE_MS = 45_000;
/** A keyframe this often: how long a browser that joined late or lost a frame waits. */
const VIDEO_KEYFRAME_SECONDS = 2;

/** What a `start` asks for. */
export interface DesktopStreamStartOptions {
  /** The panel's browser decodes H.264 (WebCodecs). False asks for JPEG frames. */
  video?: boolean;
  /** Frame rate, size and bitrate (`stream-profiles.ts`). Another level restarts the stream. */
  quality?: StreamQuality;
  /** The whole screen (default) or one window the user picks. Another source restarts the stream. */
  source?: DesktopStreamSource;
  /**
   * Forget the window picked before and ask the user again (`source: 'window'`
   * only): the stream restarts and the desktop shows its window picker.
   */
  pick?: boolean;
  /**
   * With `source: 'window'`: the app the agent works on (as desktop_list_apps
   * names it). The stream shows that app's window with the restore token the
   * agent's window captures saved, so the user is not asked again and the
   * live view never falls back to the whole screen.
   */
  app?: string;
  /**
   * The sandbox thread whose desktop this is: its events name it, so the panel
   * tells it from the user's own desktop. Absent on the user's computer.
   */
  threadId?: string;
}

export type DesktopStreamBackend = 'portal' | 'x11';

/** The capture backend for this runner's session, or null when it has no screen to capture. */
export function desktopStreamBackend(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): DesktopStreamBackend | null {
  if (platform !== 'linux') return null;
  if (env.WAYLAND_DISPLAY) return 'portal';
  if (env.DISPLAY) return 'x11';
  return null;
}

export interface HelperProcess {
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
  kill(signal?: number | NodeJS.Signals): void;
  exited: Promise<number>;
}

/** What the stream tells the user's browsers. */
export type DesktopStreamEvent =
  | { type: 'stream'; data: WSDesktopStreamFrameData }
  | { type: 'state'; data: WSDesktopStreamStateData };

/** The state after a `start` call, with why it is unavailable. */
export interface DesktopStreamStartResult {
  state: DesktopStreamState;
  reason?: string;
}

/** One status line of the helper (its stderr). */
export const helperStatusSchema = z.object({
  state: z.enum(['consent', 'live', 'stopped']),
  reason: z.string().optional(),
});
export type DesktopStreamHelperStatus = z.infer<typeof helperStatusSchema>;

/** Where the helper and the portal's restore tokens live (owner-only). */
export const DESKTOP_CAPTURE_DIR = join(DATA_DIR, 'desktop-stream');

/**
 * The Python that runs the capture helper: the system's own when there is one.
 * Its packages (`python3-gi`, GStreamer) are installed for that one only, and a
 * version manager (mise, pyenv) may put another `python3` first in `PATH`, as
 * Railway's sandbox image does.
 */
export function capturePython(systemPython = '/usr/bin/python3'): string {
  return existsSync(systemPython) ? systemPython : 'python3';
}

/** Start the capture helper with stdin kept open (it stops when stdin closes). */
export function spawnCaptureHelper(args: string[]): HelperProcess {
  return Bun.spawn([capturePython(), '-I', ...args], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
}

/**
 * Write the capture helper into `dataDir` once per version and answer its
 * path, or null when it cannot be written. Owner-only, since it runs with
 * the user's rights.
 */
export function ensureCaptureHelper(dataDir: string): string | null {
  const path = join(dataDir, `helper-v${DESKTOP_STREAM_HELPER_VERSION}.py`);
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    if (!existsSync(path) || readFileSync(path, 'utf8') !== DESKTOP_STREAM_HELPER_SOURCE) {
      writeFileSync(path, DESKTOP_STREAM_HELPER_SOURCE, { mode: 0o600 });
    }
    chmodSync(path, 0o600);
    return path;
  } catch (error) {
    log.warn('Desktop stream helper could not be written', {
      namespace: NS,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** One frame of the helper's stdout. */
export interface HelperFrame {
  payload: Uint8Array;
  width: number;
  height: number;
  /** 0 JPEG, 1 H.264 keyframe, 2 H.264 delta frame. */
  kind: number;
}

/** The first frame of `pending`, `more` when it is not complete yet, `broken` when no helper sends it. */
function nextFrame(pending: Uint8Array): { frame: HelperFrame; size: number } | 'more' | 'broken' {
  if (pending.length < HEADER_BYTES) return 'more';
  const view = new DataView(pending.buffer, pending.byteOffset, HEADER_BYTES);
  const length = view.getUint32(0);
  const kind = view.getUint32(12);
  if (length > MAX_FRAME_BYTES) return 'broken';
  if (pending.length < HEADER_BYTES + length) return 'more';
  if (kind !== KIND_JPEG && kind !== KIND_H264_KEY && kind !== KIND_H264_DELTA) return 'broken';
  return {
    frame: {
      payload: pending.subarray(HEADER_BYTES, HEADER_BYTES + length),
      width: view.getUint32(4),
      height: view.getUint32(8),
      kind,
    },
    size: HEADER_BYTES + length,
  };
}

/**
 * Read the helper's frames: a 16-byte header (u32 length, u32 width, u32
 * height, u32 kind, big-endian) then the payload. `onFrame` answers false to
 * stop reading. Answers `broken` on a frame no helper sends, `ended` otherwise.
 */
export async function readHelperFrames(
  stdout: ReadableStream<Uint8Array>,
  onFrame: (frame: HelperFrame) => boolean | void,
): Promise<'ended' | 'broken'> {
  let pending = new Uint8Array(0);
  try {
    for await (const chunk of stdout) {
      const joined = new Uint8Array(pending.length + chunk.length);
      joined.set(pending);
      joined.set(chunk, pending.length);
      pending = joined;
      for (let next = nextFrame(pending); next !== 'more'; next = nextFrame(pending)) {
        if (next === 'broken') return 'broken';
        if (onFrame(next.frame) === false) return 'ended';
        pending = pending.slice(next.size);
      }
    }
  } catch {
    // The helper exited; its `exited` reports it.
  }
  return 'ended';
}

export interface DesktopStreamDeps {
  /** Start the helper (tests replace it with a fake). */
  spawnHelper?: (args: string[]) => HelperProcess;
  emit?: (userId: string, event: DesktopStreamEvent) => void;
  backend?: () => DesktopStreamBackend | null;
  dataDir?: string;
  keepaliveMs?: number;
}

interface Stream {
  userId: string;
  state: DesktopStreamState;
  seq: number;
  /** Whether the helper may encode video (false: JPEG frames only). */
  video: boolean;
  quality: StreamQuality;
  source: DesktopStreamSource;
  /** The app whose window a `window` stream follows; absent for a window the user picked. */
  app?: string;
  threadId?: string;
  renewedAt: number;
  proc: HelperProcess | null;
  watchdog: ReturnType<typeof setInterval> | null;
  stopReason?: string;
}

function defaultEmit(userId: string, event: DesktopStreamEvent): void {
  if (event.type === 'stream') {
    wsBroker.emitToUser(userId, { type: 'desktop-session:stream', threadId: '', data: event.data });
  } else {
    wsBroker.emitToUser(userId, {
      type: 'desktop-session:stream-state',
      threadId: '',
      data: event.data,
    });
  }
}

/** A safe file name for a user id (ids are opaque strings). */
function fileKey(userId: string): string {
  return userId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120) || 'user';
}

/**
 * The portal's restore token per source: the screen's and the picked window's
 * are kept apart, so switching between them never asks again for the other.
 */
function tokenFileName(userId: string, source: DesktopStreamSource, app?: string): string {
  if (source === 'window' && app) return appWindowTokenName(userId, app);
  return source === 'window' ? `${fileKey(userId)}.window.token` : `${fileKey(userId)}.token`;
}

/**
 * The restore token of one user's window of one app: the agent's window
 * captures save it, and a live view that follows that app reuses it.
 */
export function appWindowTokenName(userId: string, app: string): string {
  return `${fileKey(userId)}.app-${fileKey(app.toLowerCase())}.token`;
}

/** Drop a restore token, so the desktop asks for the window again. */
function forgetToken(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch (error) {
    log.warn('Desktop stream token could not be removed', {
      namespace: NS,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** What a `start` asks for, with its defaults applied. */
interface WantedStream {
  video: boolean;
  quality: StreamQuality;
  source: DesktopStreamSource;
  pick: boolean;
  app?: string;
}

/** A `start`'s options with their defaults: `pick` and `app` only mean something for a window. */
function wantedStream(options: DesktopStreamStartOptions): WantedStream {
  const source = options.source ?? 'screen';
  const video = options.video !== false;
  const quality = options.quality ?? DEFAULT_STREAM_QUALITY;
  if (source !== 'window') return { video, quality, source, pick: false };
  return {
    video,
    quality,
    source,
    pick: options.pick === true,
    app: options.app?.trim() || undefined,
  };
}

/** Why a window stream must restart to follow another app, or null when it follows the same one. */
function followReason(stream: Stream, app: string | undefined): string | null {
  if ((stream.app ?? '') === (app ?? '')) return null;
  return app ? `Following ${app}.` : 'Switching to the window you pick.';
}

/** Why a running stream must restart for a new `start`, or null when it is a renewal. */
function restartReason(stream: Stream, wanted: WantedStream): string | null {
  // A browser that cannot decode video joined: restart as JPEG frames, which
  // every browser shows. It never switches back while it runs.
  if (stream.video && !wanted.video) return 'Restarting for a browser without video decoding.';
  if (stream.quality !== wanted.quality) return 'Changing the picture quality.';
  if (stream.source !== wanted.source) {
    return wanted.source === 'window'
      ? 'Switching to one window.'
      : 'Switching to the whole screen.';
  }
  const follow = followReason(stream, wanted.app);
  if (follow) return follow;
  if (wanted.pick) return 'Picking another window.';
  return null;
}

/** Longest wait for an exited helper's last status line (a child may hold the pipe open). */
const LAST_STATUS_WAIT_MS = 1_000;

export class DesktopStreamManager {
  private readonly streams = new Map<string, Stream>();
  private readonly spawnHelper: (args: string[]) => HelperProcess;
  private readonly emit: NonNullable<DesktopStreamDeps['emit']>;
  private readonly backend: () => DesktopStreamBackend | null;
  private readonly dataDir: string;
  private readonly keepaliveMs: number;

  constructor(deps: DesktopStreamDeps = {}) {
    this.spawnHelper = deps.spawnHelper ?? spawnCaptureHelper;
    this.emit = deps.emit ?? defaultEmit;
    this.backend = deps.backend ?? (() => desktopStreamBackend());
    this.dataDir = deps.dataDir ?? DESKTOP_CAPTURE_DIR;
    this.keepaliveMs = deps.keepaliveMs ?? DESKTOP_STREAM_KEEPALIVE_MS;
  }

  /** Whether the user's screen is streaming now (per-action captures are then skipped). */
  isLive(userId: string): boolean {
    return this.streams.get(userId)?.state === 'live';
  }

  /** The user's stream state, `stopped` when there is none. */
  stateOf(userId: string): DesktopStreamState {
    return this.streams.get(userId)?.state ?? 'stopped';
  }

  /**
   * Start the user's stream, or renew it when it runs. Answers the state after
   * the call: `unavailable` (with a reason) when this runner has no screen.
   */
  start(userId: string, options: DesktopStreamStartOptions = {}): DesktopStreamStartResult {
    const { video, quality, source, pick, app } = wantedStream(options);
    const { threadId } = options;
    const profile = DESKTOP_STREAM_PROFILES[quality];
    const existing = this.streams.get(userId);
    if (existing && existing.state !== 'stopped') {
      const restart = restartReason(existing, { video, quality, source, pick, app });
      if (!restart) {
        existing.renewedAt = Date.now();
        return { state: existing.state };
      }
      this.stop(userId, restart);
    }
    const backend = this.backend();
    if (!backend) {
      const reason = 'This runner has no graphical session to stream.';
      this.emitState({ userId, threadId }, 'unavailable', reason);
      return { state: 'unavailable', reason };
    }
    const helper = ensureCaptureHelper(this.dataDir);
    if (!helper) {
      const reason = 'The runner could not write the capture helper.';
      this.emitState({ userId, threadId }, 'unavailable', reason);
      return { state: 'unavailable', reason };
    }

    const tokenFile = join(this.dataDir, tokenFileName(userId, source, app));
    if (pick) forgetToken(tokenFile);

    const stream: Stream = {
      userId,
      state: 'starting',
      seq: 0,
      video,
      quality,
      source,
      app,
      threadId,
      renewedAt: Date.now(),
      proc: null,
      watchdog: null,
    };
    this.streams.set(userId, stream);
    this.emitState(stream, 'starting');

    let proc: HelperProcess;
    try {
      proc = this.spawnHelper([
        helper,
        '--backend',
        backend,
        '--token-file',
        tokenFile,
        '--source',
        source,
        '--codec',
        video ? 'auto' : 'jpeg',
        '--fps',
        String(profile.video.fps),
        '--width',
        String(profile.video.width),
        '--max-kbps',
        String(profile.video.maxKbps),
        '--keyframe-seconds',
        String(VIDEO_KEYFRAME_SECONDS),
        '--jpeg-fps',
        String(profile.jpeg.fps),
        '--jpeg-width',
        String(profile.jpeg.width),
        '--quality',
        String(profile.jpeg.quality),
      ]);
    } catch (error) {
      const reason = `python3 could not start: ${error instanceof Error ? error.message : String(error)}`;
      this.finish(stream, reason);
      return { state: 'unavailable', reason };
    }
    stream.proc = proc;
    stream.watchdog = setInterval(
      () => {
        if (Date.now() - stream.renewedAt > this.keepaliveMs) {
          this.stop(userId, 'The Desktop panel closed.');
        }
      },
      Math.min(5_000, this.keepaliveMs),
    );

    void this.readFrames(stream, proc.stdout);
    const statusRead = this.readStatus(stream, proc.stderr);
    void proc.exited.then(async (code) => {
      // Its last status line says why it stopped, and may be read after the exit.
      await Promise.race([statusRead, Bun.sleep(LAST_STATUS_WAIT_MS)]);
      if (this.streams.get(userId) === stream) {
        this.finish(stream, stream.stopReason ?? `The capture stopped (exit ${code}).`);
      }
    });
    metric('desktop_stream.starts', 1, {
      unit: '1',
      type: 'sum',
      attributes: { backend, codec: video ? 'auto' : 'jpeg', source, quality },
    });
    log.info('Desktop stream started', { namespace: NS, userId, backend, video, source, quality });
    return { state: 'starting' };
  }

  /** Stop the user's stream (the panel closed, or the user paused it). */
  stop(userId: string, reason?: string): void {
    const stream = this.streams.get(userId);
    if (!stream) return;
    stream.stopReason = reason;
    if (stream.proc) {
      try {
        stream.proc.kill('SIGTERM');
      } catch {
        // Already gone.
      }
    }
    this.finish(stream, reason);
  }

  /** Stop every stream (runner shutdown, tests). */
  stopAll(): void {
    for (const userId of [...this.streams.keys()]) this.stop(userId);
  }

  private finish(stream: Stream, reason?: string): void {
    if (stream.watchdog) clearInterval(stream.watchdog);
    stream.watchdog = null;
    if (this.streams.get(stream.userId) !== stream) return;
    this.streams.delete(stream.userId);
    stream.state = 'stopped';
    this.emitState(stream, 'stopped', reason);
    log.info('Desktop stream stopped', {
      namespace: NS,
      userId: stream.userId,
      frames: stream.seq,
      reason,
    });
  }

  private emitState(
    { userId, threadId }: Pick<Stream, 'userId' | 'threadId'>,
    state: DesktopStreamState,
    reason?: string,
  ): void {
    const data: WSDesktopStreamStateData = { state, at: Date.now() };
    if (reason) data.reason = reason;
    if (threadId) data.threadId = threadId;
    this.emit(userId, { type: 'state', data });
  }

  private setState(stream: Stream, state: DesktopStreamState): void {
    if (stream.state === state || this.streams.get(stream.userId) !== stream) return;
    stream.state = state;
    this.emitState(stream, state);
  }

  private async readFrames(stream: Stream, stdout: ReadableStream<Uint8Array>): Promise<void> {
    const outcome = await readHelperFrames(stdout, (frame) => {
      this.deliver(stream, frame.payload, frame.width, frame.height, frame.kind);
    });
    if (outcome === 'broken') this.stop(stream.userId, 'The capture sent a broken frame.');
  }

  private deliver(
    stream: Stream,
    payload: Uint8Array,
    width: number,
    height: number,
    kind: number,
  ): void {
    if (this.streams.get(stream.userId) !== stream) return;
    this.setState(stream, 'live');
    stream.seq += 1;
    const data: WSDesktopStreamFrameData = {
      seq: stream.seq,
      width,
      height,
      at: Date.now(),
      codec: kind === KIND_JPEG ? 'jpeg' : 'h264',
      data: Buffer.from(payload).toString('base64'),
    };
    if (kind !== KIND_JPEG) data.key = kind === KIND_H264_KEY;
    if (stream.threadId) data.threadId = stream.threadId;
    this.emit(stream.userId, { type: 'stream', data });
  }

  /** Status: one JSON object per line on stderr. */
  private async readStatus(stream: Stream, stderr: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    let buffered = '';
    try {
      for await (const chunk of stderr) {
        buffered += decoder.decode(chunk, { stream: true });
        let newline = buffered.indexOf('\n');
        while (newline >= 0) {
          this.onStatusLine(stream, buffered.slice(0, newline));
          buffered = buffered.slice(newline + 1);
          newline = buffered.indexOf('\n');
        }
        if (buffered.length > 8_192) buffered = buffered.slice(-8_192);
      }
    } catch {
      // The helper exited.
    }
  }

  private onStatusLine(stream: Stream, line: string): void {
    // GStreamer warnings and other noise are not status lines.
    if (!line.startsWith('{')) return;
    const parsed = parseStoredJson(helperStatusSchema, line, 'desktop stream helper status');
    if (!parsed.ok) return;
    const { state, reason } = parsed.value;
    if (state === 'consent' || state === 'live') this.setState(stream, state);
    else stream.stopReason = reason?.slice(0, 300) ?? stream.stopReason;
  }
}

export const desktopStream = new DesktopStreamManager();
