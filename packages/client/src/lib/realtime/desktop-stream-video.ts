import type { WSDesktopStreamFrameData } from '@funny/shared';

import { createClientLogger } from '@/lib/client-logger';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';

/**
 * The live desktop stream as video: each `desktop-session:stream` event with
 * `codec: 'h264'` carries one Annex B access unit, decoded here with WebCodecs
 * and drawn on the Desktop panel's canvas.
 *
 * A delta frame needs every frame since the last keyframe. So decoding starts
 * at a keyframe, and after a gap in `seq`, a decoder error or a decoder that
 * fell behind, frames are dropped until the next keyframe (the runner sends
 * one every two seconds).
 */

const log = createClientLogger('desktop-stream');
/** More frames than this waiting in the decoder: it fell behind, start again at a keyframe. */
const MAX_DECODE_QUEUE = 30;

/** Whether this browser decodes video with WebCodecs. */
export function canDecodeDesktopVideo(): boolean {
  return typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined';
}

/**
 * The WebCodecs codec string (`avc1.PPCCLL`) of an Annex B keyframe, read from
 * its sequence parameter set, or null when it has none.
 */
export function h264CodecString(annexB: Uint8Array): string | null {
  for (let i = 0; i + 6 < annexB.length; i += 1) {
    if (annexB[i] !== 0 || annexB[i + 1] !== 0 || annexB[i + 2] !== 1) continue;
    // NAL unit type 7 is the sequence parameter set; profile, constraints and level follow.
    if (((annexB[i + 3] ?? 0) & 0x1f) !== 7) continue;
    const hex = [annexB[i + 4], annexB[i + 5], annexB[i + 6]]
      .map((byte) => (byte ?? 0).toString(16).padStart(2, '0'))
      .join('');
    return `avc1.${hex}`;
  }
  return null;
}

/** A decoded frame (a `VideoFrame` in the browser). */
export interface DecodedFrame {
  displayWidth: number;
  displayHeight: number;
  close(): void;
}

/** The part of `VideoDecoder` this module uses. */
export interface FrameDecoder {
  readonly state: string;
  readonly decodeQueueSize: number;
  configure(config: { codec: string; optimizeForLatency: boolean }): void;
  decode(chunk: { type: 'key' | 'delta'; timestamp: number; data: Uint8Array }): void;
  close(): void;
}

export interface DesktopStreamVideoDeps<F extends DecodedFrame> {
  createDecoder: (onFrame: (frame: F) => void, onError: (error: Error) => void) => FrameDecoder;
  draw: (canvas: HTMLCanvasElement, frame: F) => void;
  /** The decoded size, on every frame (the receiver ignores an unchanged one). */
  onSize: (size: { width: number; height: number }) => void;
}

export interface DesktopStreamVideo {
  /** A video frame arrived from the server. */
  push(data: WSDesktopStreamFrameData): void;
  /** Draw on this canvas from now on (and the latest frame at once). Returns the detach. */
  attach(canvas: HTMLCanvasElement): () => void;
  /** The stream stopped: drop the decoder and the latest frame. */
  reset(): void;
}

function fromBase64(text: string): Uint8Array | null {
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export function createDesktopStreamVideo<F extends DecodedFrame>(
  deps: DesktopStreamVideoDeps<F>,
): DesktopStreamVideo {
  let decoder: FrameDecoder | null = null;
  let codec: string | null = null;
  let lastSeq = 0;
  let needKey = true;
  let latest: F | null = null;
  let canvas: HTMLCanvasElement | null = null;

  const dropDecoder = () => {
    if (decoder && decoder.state !== 'closed') {
      try {
        decoder.close();
      } catch {
        // Already closed by its own error.
      }
    }
    decoder = null;
    codec = null;
    needKey = true;
  };

  const onFrame = (frame: F) => {
    latest?.close();
    latest = frame;
    deps.onSize({ width: frame.displayWidth, height: frame.displayHeight });
    if (canvas) deps.draw(canvas, frame);
  };

  const onError = (error: Error) => {
    log.warn('desktop stream decoder failed', { error: error.message });
    dropDecoder();
  };

  /** A decoder configured for `next`, reusing the current one when the codec did not change. */
  const decoderFor = (next: string): FrameDecoder => {
    if (decoder && decoder.state !== 'closed' && codec === next) return decoder;
    dropDecoder();
    const created = deps.createDecoder(onFrame, onError);
    created.configure({ codec: next, optimizeForLatency: true });
    decoder = created;
    codec = next;
    return created;
  };

  return {
    push(data) {
      if (!data.data) return;
      if (data.seq !== lastSeq + 1) needKey = true;
      lastSeq = data.seq;
      const key = data.key === true;
      if (needKey && !key) return;
      const bytes = fromBase64(data.data);
      if (!bytes) {
        needKey = true;
        return;
      }
      try {
        let target = decoder;
        if (key) {
          const next = h264CodecString(bytes);
          if (!next) {
            needKey = true;
            return;
          }
          target = decoderFor(next);
        }
        if (!target || target.state === 'closed') {
          needKey = true;
          return;
        }
        if (target.decodeQueueSize > MAX_DECODE_QUEUE) {
          dropDecoder();
          return;
        }
        needKey = false;
        target.decode({ type: key ? 'key' : 'delta', timestamp: data.at * 1000, data: bytes });
      } catch (error) {
        onError(error instanceof Error ? error : new Error(String(error)));
      }
    },
    attach(target) {
      canvas = target;
      if (latest) deps.draw(target, latest);
      return () => {
        if (canvas === target) canvas = null;
      };
    },
    reset() {
      dropDecoder();
      lastSeq = 0;
      latest?.close();
      latest = null;
    },
  };
}

function drawVideoFrame(canvas: HTMLCanvasElement, frame: VideoFrame): void {
  if (canvas.width !== frame.displayWidth) canvas.width = frame.displayWidth;
  if (canvas.height !== frame.displayHeight) canvas.height = frame.displayHeight;
  canvas.getContext('2d')?.drawImage(frame, 0, 0, canvas.width, canvas.height);
}

/** The decoder of this tab's live desktop stream. */
export const desktopStreamVideo: DesktopStreamVideo = createDesktopStreamVideo<VideoFrame>({
  createDecoder: (onFrame, onError) => {
    const decoder = new VideoDecoder({ output: onFrame, error: onError });
    return {
      get state() {
        return decoder.state;
      },
      get decodeQueueSize() {
        return decoder.decodeQueueSize;
      },
      configure: (config) => decoder.configure(config),
      decode: (chunk) => decoder.decode(new EncodedVideoChunk(chunk)),
      close: () => decoder.close(),
    };
  },
  draw: drawVideoFrame,
  onSize: (size) => useDesktopPanelStore.getState().applyStreamVideo(size),
});
