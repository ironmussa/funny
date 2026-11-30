/**
 * The capture helper's window crop: GNOME sends a window as a monitor-sized
 * buffer whose alpha marks the window (opaque), its shadow (translucent) and
 * the rest (transparent). `opaque_box` finds the window, which `videocrop`
 * then cuts out. Runs the helper's own Python; skipped without python3.
 */
import { describe, expect, test } from 'bun:test';

import { DESKTOP_STREAM_HELPER_SOURCE } from '../../services/desktop-automation/desktop-stream-helper.js';

const python = Bun.which('python3');

function opaqueBoxSource(): string {
  const start = DESKTOP_STREAM_HELPER_SOURCE.indexOf('def opaque_box(');
  const end = DESKTOP_STREAM_HELPER_SOURCE.indexOf('def follow_window(');
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return DESKTOP_STREAM_HELPER_SOURCE.slice(start, end);
}

/** Run `opaque_box` on synthetic BGRx frames, answering one JSON line per case. */
function runCases(): unknown[] {
  const script = `${opaqueBoxSource()}
import json

def frame(width, height, stride, box, shadow=4):
    data = bytearray(stride * height)
    left, top, right, bottom = box
    for y in range(height):
        for x in range(width):
            inside = left <= x < right and top <= y < bottom
            near = left - shadow <= x < right + shadow and top - shadow <= y < bottom + shadow
            i = y * stride + x * 4
            if inside:
                data[i:i + 4] = bytes([240, 240, 240, 255])
            elif near:
                data[i + 3] = 6
    return bytes(data)

print(json.dumps(opaque_box(frame(64, 40, 256, (10, 6, 50, 30)), 64, 40, 3)))
print(json.dumps(opaque_box(frame(64, 40, 272, (10, 6, 50, 30)), 64, 40, 3)))
print(json.dumps(opaque_box(bytes(256 * 40), 64, 40, 3)))
`;
  const run = Bun.spawnSync([python!, '-I', '-c', script]);
  expect(run.stderr.toString()).toBe('');
  return run.stdout
    .toString()
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}

describe.skipIf(!python)('desktop stream helper: window crop', () => {
  test('finds the opaque window inside a monitor-sized frame, shadow left out', () => {
    const [plain, padded, empty] = runCases();
    // Every second row is read: the bottom edge rounds up to the next even row.
    expect(plain).toEqual([10, 6, 50, 30]);
    // A row stride wider than the frame does not shift the box.
    expect(padded).toEqual([10, 6, 50, 30]);
    // Nothing opaque: no crop.
    expect(empty).toBeNull();
  });
});
