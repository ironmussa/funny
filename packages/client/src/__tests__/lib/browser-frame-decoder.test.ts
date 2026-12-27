import { describe, expect, test } from 'bun:test';

import { createFrameDecoder } from '@/lib/browser-frame-decoder';

interface TestFrame {
  base64: string;
  close(): void;
}

/** A decode the test finishes by hand, and the frame it yields. */
function harness() {
  const pending: Array<{ base64: string; resolve: () => void; reject: () => void }> = [];
  const drawn: string[] = [];
  const closed: string[] = [];
  const events: string[] = [];
  const decoder = createFrameDecoder<TestFrame>({
    decode: (base64) =>
      new Promise((resolve, reject) => {
        pending.push({
          base64,
          resolve: () => resolve({ base64, close: () => closed.push(base64) }),
          reject: () => reject(new Error('bad jpeg')),
        });
      }),
    draw: (frame) => drawn.push(frame.base64),
    onStarted: () => events.push('started'),
    onCompleted: () => events.push('completed'),
    onFailed: () => events.push('failed'),
    onSkipped: () => events.push('skipped'),
  });
  const settle = async (outcome: 'resolve' | 'reject' = 'resolve') => {
    pending.shift()?.[outcome]();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { decoder, pending, drawn, closed, events, settle };
}

describe('createFrameDecoder', () => {
  test('decodes one frame at a time and only the newest frame waits', async () => {
    const h = harness();
    h.decoder.push('f1');
    h.decoder.push('f2');
    h.decoder.push('f3');
    h.decoder.push('f4');
    // f1 decodes; f2 and f3 were replaced while waiting.
    expect(h.pending.map((p) => p.base64)).toEqual(['f1']);

    await h.settle();
    expect(h.drawn).toEqual(['f1']);
    expect(h.pending.map((p) => p.base64)).toEqual(['f4']);

    await h.settle();
    expect(h.drawn).toEqual(['f1', 'f4']);
    expect(h.events.filter((e) => e === 'skipped')).toHaveLength(2);
    expect(h.events.filter((e) => e === 'started')).toHaveLength(2);
  });

  test('closes every frame once drawn', async () => {
    const h = harness();
    h.decoder.push('f1');
    await h.settle();
    expect(h.closed).toEqual(['f1']);
  });

  test('a failed decode moves on to the waiting frame', async () => {
    const h = harness();
    h.decoder.push('bad');
    h.decoder.push('good');
    await h.settle('reject');
    expect(h.events).toContain('failed');
    await h.settle();
    expect(h.drawn).toEqual(['good']);
  });

  test('after dispose nothing is drawn and a late frame is still closed', async () => {
    const h = harness();
    h.decoder.push('f1');
    h.decoder.push('f2');
    h.decoder.dispose();
    await h.settle();
    expect(h.drawn).toEqual([]);
    expect(h.closed).toEqual(['f1']);
    expect(h.pending).toHaveLength(0);
    h.decoder.push('f3');
    expect(h.pending).toHaveLength(0);
  });

  test('supports binary Uint8Array frames without base64 conversion', async () => {
    const drawn: Uint8Array[] = [];
    const decoder = createFrameDecoder<{ bytes: Uint8Array; close(): void }, Uint8Array>({
      decode: async (bytes) => ({ bytes, close: () => {} }),
      draw: (frame) => drawn.push(frame.bytes),
    });
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    decoder.push(jpeg);
    await Promise.resolve();
    await Promise.resolve();
    expect(drawn).toEqual([jpeg]);
  });
});
