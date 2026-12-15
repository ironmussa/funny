import { describe, expect, test } from 'bun:test';

import { summarizeReactCommit } from '@/lib/react-commit-telemetry';

describe('summarizeReactCommit', () => {
  test('a long commit names its surface, phase and view', () => {
    const summary = summarizeReactCommit(
      { surface: 'conversation', phase: 'update', actualDuration: 182.4, baseDuration: 640.6 },
      '/projects/p1/threads/t1',
    );

    expect(summary).toEqual({
      durationMs: 182,
      attributes: { surface: 'conversation', phase: 'update', view: 'projects', base_ms: '641' },
    });
  });

  test('the root path is the threads view', () => {
    const summary = summarizeReactCommit(
      { surface: 'sidebar', phase: 'mount', actualDuration: 75, baseDuration: 75 },
      '/',
    );

    expect(summary?.attributes.view).toBe('threads');
  });

  test('a commit under 50 ms is not reported', () => {
    expect(
      summarizeReactCommit(
        { surface: 'prompt', phase: 'update', actualDuration: 49.9, baseDuration: 300 },
        '/',
      ),
    ).toBeNull();
  });
});
