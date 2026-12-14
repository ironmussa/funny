import { describe, expect, test } from 'bun:test';

import {
  DEFAULT_WORKTREE_CLEANUP_POLICY,
  effectiveProjectRules,
  parseStoredPolicy,
  planWorktreeCleanup,
  type CleanupThreadRow,
  type WorktreeCleanupRules,
} from '../worktree-cleanup.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-09T12:00:00Z');
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

function row(overrides: Partial<CleanupThreadRow> = {}): CleanupThreadRow {
  return {
    id: 't1',
    projectId: 'p1',
    isScratch: false,
    mode: 'worktree',
    runtime: 'local',
    provider: 'claude',
    status: 'completed',
    archived: false,
    worktreePath: '/wt/one',
    branch: 'feat/one',
    updatedAt: ago(1),
    completedAt: ago(1),
    ...overrides,
  };
}

const rules: WorktreeCleanupRules = {
  inactiveDays: 30,
  settledDays: 7,
  mergedPrs: false,
  settledWithoutCommits: false,
  keepLocalChanges: 'uncommitted',
};

function plan(threads: CleanupThreadRow[], r: WorktreeCleanupRules | null = rules) {
  return planWorktreeCleanup({
    threads,
    rulesFor: () => r,
    scratchRules: r,
    now: NOW,
  });
}

describe('planWorktreeCleanup', () => {
  test('an inactive worktree is a candidate', () => {
    const result = plan([row({ status: 'idle', updatedAt: ago(31), completedAt: null })]);
    expect(result.worktrees).toHaveLength(1);
    expect(result.worktrees[0].triggers).toEqual(['inactive']);
  });

  test('a thread settled for the configured days is a candidate', () => {
    const result = plan([row({ completedAt: ago(8), updatedAt: ago(8) })]);
    expect(result.worktrees[0].triggers).toEqual(['settled']);
  });

  test('settledDays 0 removes at the next cleanup', () => {
    const result = plan([row({ completedAt: ago(0), updatedAt: ago(0) })], {
      ...rules,
      settledDays: 0,
    });
    expect(result.worktrees[0].triggers).toEqual(['settled']);
  });

  test('a recent worktree is not a candidate', () => {
    expect(plan([row()]).worktrees).toHaveLength(0);
  });

  test('an active session is never removed', () => {
    const result = plan([row({ status: 'running', updatedAt: ago(90) })]);
    expect(result.worktrees).toHaveLength(0);
    expect(result.skipped[0].reason).toBe('active-session');
  });

  test('a worktree shared by two threads is never removed', () => {
    const result = plan([
      row({ id: 'a', updatedAt: ago(90), completedAt: ago(90) }),
      row({ id: 'b', updatedAt: ago(90), completedAt: ago(90), worktreePath: '/wt/one/' }),
    ]);
    expect(result.worktrees).toHaveLength(0);
    expect(result.skipped[0]).toMatchObject({ reason: 'shared', threadIds: ['a', 'b'] });
  });

  test("another user's thread on the same path makes the worktree shared", () => {
    const old = { updatedAt: ago(90), completedAt: ago(90) };
    const result = plan([row({ id: 'a', ...old }), row({ id: 'b', ...old, foreign: true })]);
    expect(result.worktrees).toHaveLength(0);
    expect(result.skipped[0].reason).toBe('shared');
  });

  test('a pending scheduled wake or a running command keeps the worktree', () => {
    const result = plan([
      row({ updatedAt: ago(90), completedAt: ago(90), hasEnabledSchedule: true }),
    ]);
    expect(result.worktrees).toHaveLength(0);
    expect(result.skipped[0].reason).toBe('active-session');
  });

  test('a factory-managed worktree is kept', () => {
    const result = plan([row({ updatedAt: ago(90), completedAt: ago(90), managed: true })]);
    expect(result.skipped[0].reason).toBe('managed');
  });

  test('merged-pr and no-commits are left for the runner to confirm', () => {
    const result = plan([row()], { ...rules, mergedPrs: true, settledWithoutCommits: true });
    expect(result.worktrees[0]).toMatchObject({
      triggers: [],
      conditional: ['merged-pr', 'no-commits'],
    });
  });

  test('no-commits needs a settled thread', () => {
    const result = plan([row({ status: 'idle' })], { ...rules, settledWithoutCommits: true });
    expect(result.worktrees).toHaveLength(0);
  });

  test('sandbox, external, local-mode threads and projects without rules are ignored', () => {
    const old = { updatedAt: ago(90), completedAt: ago(90) };
    expect(plan([row({ ...old, runtime: 'sandbox' })]).worktrees).toHaveLength(0);
    expect(plan([row({ ...old, provider: 'external' })]).worktrees).toHaveLength(0);
    expect(plan([row({ ...old, mode: 'local' })]).worktrees).toHaveLength(0);
    expect(plan([row(old)], null).worktrees).toHaveLength(0);
  });

  test('scratch folders follow the inactive and settled rules', () => {
    const scratch = row({
      id: 's1',
      isScratch: true,
      projectId: null,
      mode: 'local',
      worktreePath: null,
      updatedAt: ago(40),
      completedAt: ago(40),
    });
    expect(plan([scratch]).scratch).toEqual([
      { threadId: 's1', triggers: ['inactive', 'settled'] },
    ]);
    expect(plan([{ ...scratch, hasEnabledSchedule: true }]).scratch).toHaveLength(0);
    expect(plan([{ ...scratch, status: 'running' }]).scratch).toHaveLength(0);
  });
});

describe('effectiveProjectRules', () => {
  const off = { ...DEFAULT_WORKTREE_CLEANUP_POLICY, enabled: false };
  const on = { ...DEFAULT_WORKTREE_CLEANUP_POLICY, enabled: true };

  test('inherit follows the user switch, and a manual run ignores it', () => {
    expect(effectiveProjectRules(off, { mode: 'inherit' })).toBeNull();
    expect(effectiveProjectRules(on, null)).not.toBeNull();
    expect(effectiveProjectRules(off, null, { manual: true })).not.toBeNull();
  });

  test('off never runs, custom always does', () => {
    expect(effectiveProjectRules(on, { mode: 'off' }, { manual: true })).toBeNull();
    expect(effectiveProjectRules(off, { mode: 'custom', rules })).toEqual(rules);
  });
});

describe('archive and Done options (issue #594)', () => {
  test('default: archive removes, Done does not', () => {
    expect(DEFAULT_WORKTREE_CLEANUP_POLICY.removeOnArchive).toBe(true);
    expect(DEFAULT_WORKTREE_CLEANUP_POLICY.removeOnDone).toBe(false);
  });

  test('a policy stored before the options existed gets their defaults', () => {
    const {
      removeOnArchive: _a,
      removeOnDone: _d,
      ...old
    } = {
      ...DEFAULT_WORKTREE_CLEANUP_POLICY,
      enabled: true,
      deleteWithThreads: false,
    };
    expect(parseStoredPolicy(JSON.stringify(old))).toEqual({
      ok: true,
      value: { ...DEFAULT_WORKTREE_CLEANUP_POLICY, enabled: true, deleteWithThreads: false },
    });
  });

  test('stored values win, and an invalid field is unreadable', () => {
    const stored = parseStoredPolicy(
      JSON.stringify({ removeOnArchive: false, removeOnDone: true }),
    );
    expect(stored.ok && stored.value).toMatchObject({ removeOnArchive: false, removeOnDone: true });
    expect(parseStoredPolicy(JSON.stringify({ removeOnDone: 'yes' })).ok).toBe(false);
    expect(parseStoredPolicy('not json').ok).toBe(false);
  });
});
