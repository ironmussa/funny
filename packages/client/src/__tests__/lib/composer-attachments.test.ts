import { describe, expect, test } from 'bun:test';

import { onComposerFile, sendFileToComposer } from '@/lib/composer-attachments';

const file = (name: string) => new File(['x'], name, { type: 'image/png' });

describe('composer attachments', () => {
  test('a file reaches the composer of its thread only', () => {
    const got: string[] = [];
    const off = onComposerFile('t1', (f) => void got.push(f.name));
    expect(sendFileToComposer('t1', file('a.png'))).toBe(true);
    expect(sendFileToComposer('t2', file('b.png'))).toBe(false);
    expect(got).toEqual(['a.png']);
    off();
  });

  test('with two composers of one thread, the one mounted last gets it once', () => {
    const first: string[] = [];
    const second: string[] = [];
    const offFirst = onComposerFile('t1', (f) => void first.push(f.name));
    const offSecond = onComposerFile('t1', (f) => void second.push(f.name));
    sendFileToComposer('t1', file('a.png'));
    expect([first, second]).toEqual([[], ['a.png']]);
    // When it unmounts, the other one receives.
    offSecond();
    sendFileToComposer('t1', file('b.png'));
    expect(first).toEqual(['b.png']);
    offFirst();
  });

  test('with no composer mounted, nothing receives and the sender is told', () => {
    const off = onComposerFile('t1', () => {});
    off();
    expect(sendFileToComposer('t1', file('a.png'))).toBe(false);
  });
});
