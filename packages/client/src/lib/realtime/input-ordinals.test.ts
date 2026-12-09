import { describe, expect, it } from 'bun:test';

import { createInputOrdinals } from './input-ordinals';

describe('input ordinals', () => {
  it('count up per key, even within one millisecond', () => {
    const ordinals = createInputOrdinals(() => 5);
    const a1 = ordinals.next('a');
    expect(ordinals.next('a')).toBe(a1 + 1n);
    expect(ordinals.next('a')).toBe(a1 + 2n);
    expect(ordinals.next('b')).toBe(a1);
  });

  it('never go backwards when the clock does', () => {
    let clock = 10;
    const ordinals = createInputOrdinals(() => clock);
    const before = ordinals.next('a');
    clock = 2;
    expect(ordinals.next('a')).toBe(before + 1n);
  });

  // Regression: the server keeps the highest accepted ordinal per user and
  // session for 10 minutes and drops anything not above it. A page reload used
  // to restart the counter at 1, so every browser-panel input (including "Hand
  // back to agent") and terminal keystroke was silently dropped for 10 minutes.
  it('stay above the previous page after a reload', () => {
    let clock = 1_000_000;
    const previousPage = createInputOrdinals(() => clock);
    let highest = 0n;
    for (let i = 0; i < 500; i++) highest = previousPage.next('thread:t1');
    clock += 1;
    const reloadedPage = createInputOrdinals(() => clock);
    expect(reloadedPage.next('thread:t1')).toBeGreaterThan(highest);
  });
});
