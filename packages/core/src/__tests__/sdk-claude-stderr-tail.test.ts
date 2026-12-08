import { describe, test, expect } from 'bun:test';

import { appendStderrTail, STDERR_TAIL_CHUNKS } from '../agents/sdk-claude.js';

describe('appendStderrTail', () => {
  test('keeps only the last STDERR_TAIL_CHUNKS chunks', () => {
    const buffer: string[] = [];
    for (let i = 0; i < STDERR_TAIL_CHUNKS * 3; i++) appendStderrTail(buffer, `line ${i}`);
    expect(buffer).toHaveLength(STDERR_TAIL_CHUNKS);
    expect(buffer[0]).toBe(`line ${STDERR_TAIL_CHUNKS * 2}`);
    expect(buffer.at(-1)).toBe(`line ${STDERR_TAIL_CHUNKS * 3 - 1}`);
  });

  test('keeps everything under the limit', () => {
    const buffer: string[] = [];
    appendStderrTail(buffer, 'a');
    appendStderrTail(buffer, 'b');
    expect(buffer).toEqual(['a', 'b']);
  });
});
