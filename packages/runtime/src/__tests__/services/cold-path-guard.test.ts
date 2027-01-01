import { describe, expect, test } from 'bun:test';

import { shouldForceColdPathRecovery } from '../../services/agent-startup/cold-path-guard.js';

describe('shouldForceColdPathRecovery', () => {
  const baseThread = {
    sessionId: 'sess-1',
    contextRecoveryReason: null,
    mergedAt: null,
  };

  test('returns true for cursor when process is gone and session exists', () => {
    expect(
      shouldForceColdPathRecovery({
        thread: baseThread,
        isRunning: false,
        provider: 'cursor',
      }),
    ).toBe(true);
  });

  // Codex resumes with its app server's `thread/resume`, which replays no
  // past items (unlike ACP `session/load`), so there is no replay race.
  test('returns false for codex even when the process is gone', () => {
    expect(
      shouldForceColdPathRecovery({
        thread: baseThread,
        isRunning: false,
        provider: 'codex',
      }),
    ).toBe(false);
  });

  // Regression: Claude SDK resumes by sessionId without the loadSession replay
  // race. Forcing recovery here invalidates the prompt cache on every
  // follow-up and burns ~25k cache_creation tokens per turn.
  test('returns false for claude even when the process is gone', () => {
    expect(
      shouldForceColdPathRecovery({
        thread: baseThread,
        isRunning: false,
        provider: 'claude',
      }),
    ).toBe(false);
  });

  // Antigravity and Grok support ACP `session/resume` without history
  // replay, so cold-path recovery must not wipe its sessionId on restarts.
  test.each(['antigravity', 'grok'] as const)(
    'returns false for %s when the process is gone',
    (provider) => {
      expect(
        shouldForceColdPathRecovery({
          thread: baseThread,
          isRunning: false,
          provider,
        }),
      ).toBe(false);
    },
  );

  // Nobody declared that they resume without a replay: the careful answer is recovery.
  test.each(['opencode', 'llm-api', 'my-external-agent'])(
    'returns true for %s when the process is gone',
    (provider) => {
      expect(shouldForceColdPathRecovery({ thread: baseThread, isRunning: false, provider })).toBe(
        true,
      );
    },
  );

  test('returns false when the agent process is still running', () => {
    expect(
      shouldForceColdPathRecovery({
        thread: baseThread,
        isRunning: true,
        provider: 'cursor',
      }),
    ).toBe(false);
  });

  test('returns false when there is no persisted sessionId', () => {
    expect(
      shouldForceColdPathRecovery({
        thread: { ...baseThread, sessionId: null },
        isRunning: false,
        provider: 'cursor',
      }),
    ).toBe(false);
  });

  test('returns false when contextRecoveryReason is already set', () => {
    expect(
      shouldForceColdPathRecovery({
        thread: { ...baseThread, contextRecoveryReason: 'provider_changed' },
        isRunning: false,
        provider: 'cursor',
      }),
    ).toBe(false);
  });

  test('returns false for post-merge threads', () => {
    expect(
      shouldForceColdPathRecovery({
        thread: { ...baseThread, mergedAt: '2026-05-10T00:00:00Z' },
        isRunning: false,
        provider: 'cursor',
      }),
    ).toBe(false);
  });

  test('returns false when thread is null', () => {
    expect(
      shouldForceColdPathRecovery({
        thread: null,
        isRunning: false,
        provider: 'cursor',
      }),
    ).toBe(false);
  });
});
