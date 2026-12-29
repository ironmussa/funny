import { beforeEach, describe, expect, test } from 'bun:test';

import { renderHook } from '@testing-library/react';

import type { SeenMessage } from '@/lib/unseen-messages';
import {
  createThreadSight,
  dismissUnseen,
  loadSeenMark,
  MIN_LOOK_MS,
  MIN_PAGE_ABSENCE_MS,
  saveSeenMark,
  useUnseenItemIds,
} from '@/stores/thread-seen-store';

const START = Date.UTC(2026, 0, 1);
let clock = START;
const now = () => clock;
const wait = (ms: number) => {
  clock += ms;
};

/** An agent's message written now. */
const written = (id: string): SeenMessage => ({
  id,
  role: 'assistant',
  content: id,
  timestamp: new Date(clock).toISOString(),
});
const loaded = (messages: SeenMessage[], hasNewer = false) => ({
  messages,
  hasOlder: false,
  hasNewer,
});
const unseen = () => renderHook(() => useUnseenItemIds('t1')).result.current;

const ON = { inView: true, pageShown: true };
const SCROLLED_AWAY = { inView: false, pageShown: true };
const PAGE_HIDDEN = { inView: true, pageShown: false };

/** A mounted conversation with `messages`, looked at for long enough. */
function watch(messages: SeenMessage[]) {
  const sight = createThreadSight('t1', loaded(messages), now);
  sight.look(ON);
  wait(MIN_LOOK_MS);
  return sight;
}

describe('createThreadSight', () => {
  let first: SeenMessage[];

  beforeEach(() => {
    window.localStorage.clear();
    dismissUnseen('t1');
    clock = START;
    first = [written('a1')];
  });

  test('a thread never opened before has no line', () => {
    watch(first);
    expect(unseen()).toBeUndefined();
  });

  test('coming back to a thread that went on marks what is new', () => {
    watch(first).dispose();
    wait(1);
    watch([...first, written('a2')]);
    expect(unseen()).toEqual(['a2']);
  });

  test('coming back to one that did not has no line', () => {
    watch(first).dispose();
    watch(first);
    expect(unseen()).toBeUndefined();
  });

  test('text that arrives while watching is not new, then or on the next visit', () => {
    watch(first).dispose();
    const sight = watch(first);
    const both = [...first, written('a2')];
    sight.update(loaded(both));
    expect(unseen()).toBeUndefined();
    sight.dispose();
    watch(both);
    expect(unseen()).toBeUndefined();
  });

  test('the line stays where it is while more text arrives', () => {
    watch(first).dispose();
    const back = [...first, written('a2')];
    const sight = watch(back);
    sight.update(loaded([...back, written('a3')]));
    expect(unseen()).toEqual(['a2']);
  });

  test('sending a message takes the line away for the rest of the visit', () => {
    watch(first).dispose();
    const back = [...first, written('a2')];
    const sight = watch(back);
    dismissUnseen('t1');
    sight.update(loaded([...back, written('a3')]));
    expect(unseen()).toEqual([]);
  });

  test('a mounted column scrolled away and back', () => {
    const sight = watch(first);
    sight.look(SCROLLED_AWAY);
    sight.update(loaded([...first, written('a2')]));
    expect(unseen()).toBeUndefined();
    sight.look(ON);
    expect(unseen()).toEqual(['a2']);
  });

  test('a hidden page is an absence only after a while', () => {
    const sight = watch(first);
    sight.look(PAGE_HIDDEN);
    const two = [...first, written('a2')];
    sight.update(loaded(two));
    wait(MIN_PAGE_ABSENCE_MS - 1);
    sight.look(ON);
    expect(unseen()).toBeUndefined();

    // What arrived in the short one was seen on the way back.
    sight.look(PAGE_HIDDEN);
    sight.update(loaded([...two, written('a3')]));
    wait(MIN_PAGE_ABSENCE_MS);
    sight.look(ON);
    expect(unseen()).toEqual(['a3']);
  });

  test('a thread passed by keeps what was new in it', () => {
    watch(first).dispose();
    const back = [...first, written('a2')];
    const glance = createThreadSight('t1', loaded(back), now);
    glance.look(ON);
    wait(MIN_LOOK_MS - 1);
    glance.dispose();
    watch(back);
    expect(unseen()).toEqual(['a2']);
  });

  test('a window that ends before the thread does does not move the mark back', () => {
    const two = [...first, written('a2')];
    const sight = watch(two);
    sight.update(loaded(first, true));
    sight.dispose();
    expect(loadSeenMark('t1')?.messageId).toBe('a2');
  });

  test('messages a refetch recovers after the return are found', () => {
    watch(first).dispose();
    const missed = written('a2');
    wait(5_000);
    const sight = watch(first);
    sight.update(loaded([...first, missed, written('live')]));
    expect(unseen()).toEqual(['a2']);
  });
});

describe('saveSeenMark', () => {
  test('keeps the threads visited last', () => {
    window.localStorage.clear();
    const mark = { messageId: 'm', chars: 1, calls: 0, at: '2026-01-01T00:00:00.000Z' };
    for (let i = 0; i < 201; i++) saveSeenMark(`old-${i}`, mark);
    expect(loadSeenMark('old-0')).toBeNull();
    expect(loadSeenMark('old-1')).toEqual(mark);
    expect(loadSeenMark('old-200')).toEqual(mark);
  });
});
