import { beforeEach, describe, expect, test } from 'bun:test';

import {
  createStreamVideo,
  type DecodedFrame,
  type StreamVideo,
  type FrameDecoder,
  h264CodecString,
} from '@/lib/realtime/stream-video';

/** An Annex B keyframe: a sequence parameter set (constrained baseline, level 3.2). */
const KEY = new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x20, 0xaa]);
const DELTA = new Uint8Array([0, 0, 0, 1, 0x41, 0x9a]);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

interface FakeFrame extends DecodedFrame {
  closed: boolean;
}

interface FakeDecoder extends FrameDecoder {
  state: string;
  decodeQueueSize: number;
  configs: string[];
  decoded: Array<'key' | 'delta'>;
  emit(): FakeFrame;
  fail(): void;
}

describe('stream video', () => {
  let decoders: FakeDecoder[];
  let sizes: Array<{ width: number; height: number }>;
  let drawn: FakeFrame[];
  let video: StreamVideo;
  let keysNeeded: number;

  const frame = (seq: number, key: boolean) => ({
    seq,
    width: 1280,
    height: 800,
    at: seq,
    codec: 'h264' as const,
    key,
    data: b64(key ? KEY : DELTA),
  });

  beforeEach(() => {
    decoders = [];
    sizes = [];
    drawn = [];
    keysNeeded = 0;
    video = createStreamVideo<FakeFrame>({
      createDecoder: (onFrame, onError) => {
        const decoder: FakeDecoder = {
          state: 'unconfigured',
          decodeQueueSize: 0,
          configs: [],
          decoded: [],
          configure(config) {
            decoder.state = 'configured';
            decoder.configs.push(config.codec);
          },
          decode: (chunk) => void decoder.decoded.push(chunk.type),
          close: () => void (decoder.state = 'closed'),
          emit() {
            const out = { displayWidth: 1280, displayHeight: 800, closed: false, close() {} };
            out.close = () => void (out.closed = true);
            onFrame(out);
            return out;
          },
          fail() {
            decoder.state = 'closed';
            onError(new Error('decode failed'));
          },
        };
        decoders.push(decoder);
        return decoder;
      },
      draw: (_canvas, decoded) => void drawn.push(decoded),
      onSize: (size) => void sizes.push(size),
      onKeyNeeded: () => void (keysNeeded += 1),
    });
  });

  test('says when a frame was dropped for want of a keyframe', () => {
    video.push(frame(1, true));
    video.push(frame(2, false));
    expect(keysNeeded).toBe(0);
    // A gap: the frames after it wait for a keyframe.
    video.push(frame(4, false));
    video.push(frame(5, false));
    expect(keysNeeded).toBe(2);
    video.push(frame(6, true));
    video.push(frame(7, false));
    expect(keysNeeded).toBe(2);
  });

  test('reads the codec string from the keyframe’s parameter set', () => {
    expect(h264CodecString(KEY)).toBe('avc1.42c020');
    expect(h264CodecString(DELTA)).toBeNull();
  });

  test('decoding starts at a keyframe, with the stream’s own codec', () => {
    video.push(frame(1, false));
    expect(decoders).toHaveLength(0);
    video.push(frame(2, true));
    video.push(frame(3, false));
    expect(decoders[0]!.configs).toEqual(['avc1.42c020']);
    expect(decoders[0]!.decoded).toEqual(['key', 'delta']);
  });

  test('after a lost frame it waits for the next keyframe, on the same decoder', () => {
    video.push(frame(1, true));
    video.push(frame(3, false));
    video.push(frame(4, false));
    video.push(frame(5, true));
    video.push(frame(6, false));
    expect(decoders).toHaveLength(1);
    expect(decoders[0]!.decoded).toEqual(['key', 'key', 'delta']);
  });

  test('a decoder error starts a new decoder at the next keyframe', () => {
    video.push(frame(1, true));
    decoders[0]!.fail();
    video.push(frame(2, false));
    video.push(frame(3, true));
    expect(decoders).toHaveLength(2);
    expect(decoders[1]!.decoded).toEqual(['key']);
  });

  test('a decoder that fell behind is dropped until the next keyframe', () => {
    video.push(frame(1, true));
    decoders[0]!.decodeQueueSize = 31;
    video.push(frame(2, false));
    expect(decoders[0]!.state).toBe('closed');
    video.push(frame(3, false));
    video.push(frame(4, true));
    expect(decoders[1]!.decoded).toEqual(['key']);
  });

  test('a decoded frame reports its size, is drawn, and frees the one before', () => {
    const canvas = {} as HTMLCanvasElement;
    video.push(frame(1, true));
    const first = decoders[0]!.emit();
    expect(sizes).toEqual([{ width: 1280, height: 800 }]);
    // A canvas attached later shows the latest frame at once.
    const detach = video.attach(canvas);
    expect(drawn).toEqual([first]);
    const second = decoders[0]!.emit();
    expect(first.closed).toBe(true);
    expect(drawn).toEqual([first, second]);
    detach();
    decoders[0]!.emit();
    expect(drawn).toHaveLength(2);
  });

  test('reset frees the latest frame and the decoder', () => {
    video.push(frame(1, true));
    const shown = decoders[0]!.emit();
    video.reset();
    expect(shown.closed).toBe(true);
    expect(decoders[0]!.state).toBe('closed');
    // A new stream starts again at 1.
    video.push(frame(1, true));
    expect(decoders).toHaveLength(2);
  });

  test('decodes binary Uint8Array and ArrayBuffer frames directly without base64', () => {
    video.push({ seq: 1, at: 1, key: true, data: KEY });
    video.push({ seq: 2, at: 2, key: false, data: DELTA.slice().buffer });
    expect(decoders).toHaveLength(1);
    expect(decoders[0]!.configs).toEqual(['avc1.42c020']);
    expect(decoders[0]!.decoded).toEqual(['key', 'delta']);
  });
});
