/**
 * A live desktop frame (H.264 or normal JPEG) reaches the browser inline as a
 * binary `Buffer` attachment without storing a resource; an oversized JPEG
 * falls back to a user-scoped resource URL; empty or too-large frames are
 * dropped.
 */
import { describe, expect, test } from 'bun:test';

import { desktopStreamPublication } from '../../services/desktop-stream-frames.js';
import { BrowserV1ResourceStore } from '../../services/socketio/browser-v1-resource-store.js';

function store() {
  let n = 0;
  return new BrowserV1ResourceStore({
    maxResourceBytes: 8 * 1024 * 1024,
    maxTotalBytes: 64 * 1024 * 1024,
    retentionMs: 30_000,
    id: () => `r${++n}`,
  });
}

const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const jpeg = jpegBytes.toString('base64');

describe('desktopStreamPublication', () => {
  test('sends a normal JPEG inline as a binary Buffer and stores nothing', () => {
    const resources = store();
    const out = desktopStreamPublication(
      'u1',
      {
        type: 'desktop-session:stream',
        data: { seq: 3, width: 960, height: 600, at: 5, data: jpeg },
      },
      resources,
    );
    expect(out).toEqual({
      type: 'desktop-session:stream',
      threadId: '',
      data: {
        seq: 3,
        width: 960,
        height: 600,
        at: 5,
        codec: 'jpeg',
        data: jpegBytes,
      },
    });
    expect(out).toMatchObject({ data: { data: expect.any(Buffer) } });
    expect(resources.get('r1', 'u1')).toBeUndefined();
  });

  test('falls back to a user-scoped resource URL for an oversized JPEG', () => {
    const resources = store();
    const bigJpeg = Buffer.alloc(1_600_000, 0xaa).toString('base64');
    const out = desktopStreamPublication(
      'u1',
      {
        type: 'desktop-session:stream',
        data: { seq: 4, width: 1920, height: 1080, at: 6, data: bigJpeg },
      },
      resources,
    );
    expect(out).toEqual({
      type: 'desktop-session:stream',
      threadId: '',
      data: {
        seq: 4,
        width: 1920,
        height: 1080,
        at: 6,
        codec: 'jpeg',
        url: '/api/browser-v1/resources/r1',
      },
    });
    expect(resources.get('r1', 'u1')?.mediaType).toBe('image/jpeg');
    // Another user cannot fetch it.
    expect(resources.get('r1', 'u2')).toBeUndefined();
  });

  test('a sandbox’s frame keeps its thread, in either codec', () => {
    for (const frame of [
      { seq: 1, width: 960, height: 600, at: 5, data: jpeg },
      { seq: 1, width: 960, height: 600, at: 5, data: jpeg, codec: 'h264', key: true },
    ]) {
      const type = 'desktop-session:stream';
      const named = desktopStreamPublication(
        'u1',
        { type, data: { ...frame, threadId: 't1' } },
        store(),
      );
      expect(named?.data).toMatchObject({ threadId: 't1' });
      const own = desktopStreamPublication('u1', { type, data: frame }, store());
      expect(own).not.toBeNull();
      expect(own?.data).not.toHaveProperty('threadId');
    }
  });

  test('drops a frame without an image or larger than the limit', () => {
    const resources = store();
    expect(
      desktopStreamPublication(
        'u1',
        { type: 'desktop-session:stream', data: { seq: 1 } },
        resources,
      ),
    ).toBeNull();
    const huge = Buffer.alloc(3 * 1024 * 1024).toString('base64');
    expect(
      desktopStreamPublication(
        'u1',
        { type: 'desktop-session:stream', data: { seq: 1, data: huge } },
        resources,
      ),
    ).toBeNull();
  });

  test('sends a video frame inline as a binary Buffer, with only the declared fields, and stores nothing', () => {
    const resources = store();
    const unitBytes = Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x20]);
    const unit = unitBytes.toString('base64');
    const out = desktopStreamPublication(
      'u1',
      {
        type: 'desktop-session:stream',
        data: {
          seq: 7,
          width: 1280,
          height: 800,
          at: 9,
          codec: 'h264',
          key: true,
          data: unit,
          extra: 'dropped',
        },
      },
      resources,
    );
    expect(out).toEqual({
      type: 'desktop-session:stream',
      threadId: '',
      data: {
        seq: 7,
        width: 1280,
        height: 800,
        at: 9,
        codec: 'h264',
        key: true,
        data: unitBytes,
      },
    });
    expect(out).toMatchObject({ data: { data: expect.any(Buffer) } });
    expect(resources.get('r1', 'u1')).toBeUndefined();
  });

  test('drops a video frame larger than the limit', () => {
    const huge = Buffer.alloc(2 * 1024 * 1024).toString('base64');
    expect(
      desktopStreamPublication(
        'u1',
        { type: 'desktop-session:stream', data: { seq: 1, codec: 'h264', key: true, data: huge } },
        store(),
      ),
    ).toBeNull();
  });
});
