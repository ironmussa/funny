import { describe, expect, test } from 'bun:test';

import { NetworkActivity } from '../chrome/network-activity.js';

function at() {
  const clock = { now: 1_000 };
  return { clock, activity: new NetworkActivity(() => clock.now) };
}

describe('NetworkActivity', () => {
  test('is busy while a request is in flight, then counts the quiet time', () => {
    const { clock, activity } = at();
    activity.started('r1', 'doc');
    clock.now += 5_000;
    expect(activity.quietMs()).toBe(0);
    activity.ended('r1');
    expect(activity.quietMs()).toBe(0);
    clock.now += 300;
    expect(activity.quietMs()).toBe(300);
  });

  test('the end of an unknown request does not restart the quiet time', () => {
    const { clock, activity } = at();
    clock.now += 400;
    activity.ended('before-attach');
    expect(activity.quietMs()).toBe(400);
  });

  test('a new document drops the requests of the previous one, not its own', () => {
    const { clock, activity } = at();
    activity.started('old', 'doc-1');
    activity.documentChanged('doc-2');
    clock.now += 100;
    expect(activity.quietMs()).toBe(100);
    activity.started('doc-3', 'doc-3', 'Document');
    activity.documentChanged('doc-3');
    clock.now += 100;
    expect(activity.quietMs()).toBe(0);
  });

  test('an event stream does not hold the page busy', () => {
    const { clock, activity } = at();
    activity.started('sse', 'doc', 'EventSource');
    clock.now += 600;
    expect(activity.quietMs()).toBe(600);
  });
});
