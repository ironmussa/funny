import { describe, expect, test } from 'bun:test';

import type { Thread } from '@funny/shared';

import { scopeFirstThreadToOpen } from '@/components/live-columns/use-grid-scope-first-thread';

function thread(id: string, createdAt: string, extra: Partial<Thread> = {}): Thread {
  // SAFETY: the decision reads only the fields set here.
  return {
    id,
    projectId: 'funny',
    title: id,
    status: 'completed',
    createdAt,
    ...extra,
  } as Thread;
}

const threads = [
  thread('older', '2026-12-01T00:00:00Z'),
  thread('newest', '2026-12-07T00:00:00Z'),
  thread('factory', '2026-12-08T00:00:00Z', { source: 'automation' }),
];

describe('scopeFirstThreadToOpen', () => {
  test('a scope that hides every column opens its first thread as the sidebar lists it', () => {
    expect(
      scopeFirstThreadToOpen({ scope: ['funny'], visibleColumnCount: 0, threads, sort: 'created' }),
    ).toBe('newest');
  });

  test('opens nothing while a column is still shown', () => {
    expect(
      scopeFirstThreadToOpen({ scope: ['funny'], visibleColumnCount: 1, threads, sort: 'created' }),
    ).toBeNull();
  });

  test('opens nothing for every project or a scope with no thread loaded', () => {
    expect(
      scopeFirstThreadToOpen({ scope: [], visibleColumnCount: 0, threads, sort: 'created' }),
    ).toBeNull();
    expect(
      scopeFirstThreadToOpen({
        scope: ['funny'],
        visibleColumnCount: 0,
        threads: [],
        sort: 'created',
      }),
    ).toBeNull();
  });
});
