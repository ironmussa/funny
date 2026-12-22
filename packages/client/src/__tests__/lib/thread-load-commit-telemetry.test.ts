/**
 * `thread.load.commit_ms` / `thread.load.paint_ms`: the time from a fetched
 * thread's publish to the conversation committing it, and to the next frame.
 */
import { describe, expect, test } from 'bun:test';

import { createThreadLoadCommitTracker } from '@/lib/thread-load-commit-telemetry';

function setup() {
  let now = 0;
  let hidden = false;
  let timesHidden = 0;
  const emitted: Array<{ name: string; value: number; attributes: Record<string, string> }> = [];
  const frames: Array<() => void> = [];
  const tracker = createThreadLoadCommitTracker({
    now: () => now,
    emit: (name, value, attributes) => emitted.push({ name, value, attributes }),
    afterNextFrame: (fn) => frames.push(fn),
    isHidden: () => hidden,
    hiddenCount: () => timesHidden,
  });
  return {
    tracker,
    emitted,
    advance: (ms: number) => (now += ms),
    hide: () => {
      hidden = true;
      timesHidden += 1;
    },
    show: () => (hidden = false),
    paint: () => frames.splice(0).forEach((fn) => fn()),
  };
}

describe('thread load commit telemetry', () => {
  test('a published thread reports its commit and the frame after it', () => {
    const { tracker, emitted, advance, paint } = setup();
    tracker.published('t1', 'select', 'transition', 200);
    advance(1200);
    tracker.committed('t1');
    advance(300);
    paint();
    const attributes = { path: 'select', priority: 'transition', messages: '200' };
    expect(emitted).toEqual([
      { name: 'thread.load.commit_ms', value: 1200, attributes },
      { name: 'thread.load.paint_ms', value: 1500, attributes },
    ]);
  });

  test('only the first commit after a publish answers it', () => {
    const { tracker, emitted } = setup();
    tracker.committed('t1');
    tracker.published('t1', 'live', 'urgent', 5);
    tracker.committed('t1');
    tracker.committed('t1');
    expect(emitted.map((e) => e.name)).toEqual(['thread.load.commit_ms']);
  });

  test('a commit long after a publish nobody showed is not reported', () => {
    const { tracker, emitted, advance } = setup();
    tracker.published('t1', 'live', 'urgent', 5);
    advance(60_000);
    tracker.committed('t1');
    expect(emitted).toEqual([]);
  });

  test('a page hidden before the frame reports no paint', () => {
    const { tracker, emitted, advance, paint, hide, show } = setup();
    tracker.published('t1', 'select', 'urgent', 5);
    tracker.committed('t1');
    hide();
    advance(600_000);
    show();
    paint();
    expect(emitted.map((e) => e.name)).toEqual(['thread.load.commit_ms']);
  });

  test('a load published or committed around a hidden page is not reported', () => {
    const { tracker, emitted, paint, hide, show } = setup();
    tracker.published('t1', 'live', 'urgent', 5);
    hide();
    tracker.published('t2', 'live', 'urgent', 5);
    show();
    tracker.committed('t1');
    tracker.committed('t2');
    paint();
    expect(emitted).toEqual([]);
  });

  test('many publishes keep a bounded number of marks, dropping the oldest', () => {
    const { tracker, emitted } = setup();
    for (let i = 0; i < 60; i++) tracker.published(`t${i}`, 'live', 'urgent', 1);
    tracker.committed('t0');
    tracker.committed('t59');
    expect(emitted).toHaveLength(1);
  });
});
