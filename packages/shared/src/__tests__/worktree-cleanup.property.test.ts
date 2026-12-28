/**
 * The planner names what the runner then deletes. Whatever the threads and the
 * rules, it never names a workspace that somebody may still use.
 */
import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import {
  ACTIVE_THREAD_STATUSES,
  planWorktreeCleanup,
  type CleanupThreadRow,
  type WorktreeCleanupRules,
} from '../worktree-cleanup.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-09T12:00:00Z');
/** Half days around the limits the rules below use, so both sides of each are common. */
const moment = fc
  .integer({ min: 0, max: 8 })
  .map((n) => new Date(NOW - (n * DAY) / 2).toISOString());
const rarely = fc.nat(9).map((n) => n === 0);

const thread: fc.Arbitrary<Omit<CleanupThreadRow, 'id'>> = fc.record({
  projectId: fc.constantFrom('p1', 'p1', 'p1', 'p2', null),
  isScratch: fc.nat(3).map((n) => n === 0),
  mode: fc.constantFrom('worktree', 'worktree', 'worktree', 'local'),
  runtime: fc.constantFrom('local', 'local', 'sandbox'),
  provider: fc.constantFrom('claude', 'claude', 'external'),
  status: fc.constantFrom('completed', 'failed', 'stopped', 'idle', 'running', 'waiting'),
  archived: rarely,
  // The first three are one folder.
  worktreePath: fc.constantFrom('/wt/a', '/wt/a/', '/WT/A', '/wt/b', '/wt/c', '/wt/d', null),
  branch: fc.constantFrom('feat', null),
  updatedAt: moment,
  completedAt: fc.option(moment, { nil: null }),
  managed: rarely,
  foreign: rarely,
  hasEnabledSchedule: rarely,
});
const threads = fc
  .array(thread, { maxLength: 6 })
  .map((rows) => rows.map((row, i): CleanupThreadRow => ({ ...row, id: `t${i}` })));
const rules: fc.Arbitrary<WorktreeCleanupRules> = fc.record({
  inactiveDays: fc.constantFrom(null, 0, 1, 3),
  settledDays: fc.constantFrom(null, 0, 1, 2),
  mergedPrs: fc.boolean(),
  settledWithoutCommits: fc.boolean(),
  keepLocalChanges: fc.constant('uncommitted' as const),
});

const folder = (path: string | null) => path?.replace(/\/$/, '').toLowerCase();
const inUse = (t: CleanupThreadRow) =>
  ACTIVE_THREAD_STATUSES.has(t.status) || !!t.hasEnabledSchedule;
const quietFor = (t: CleanupThreadRow, days: number) =>
  [t.updatedAt, t.completedAt].every((at) => !at || NOW - Date.parse(at) >= days * DAY);

describe('the cleanup planner, over any threads and rules', () => {
  test('a worktree it names belongs to one idle thread of a project that cleans up', () => {
    fc.assert(
      fc.property(threads, rules, (rows, projectRules) => {
        const plan = planWorktreeCleanup({
          threads: rows,
          rulesFor: (projectId) => (projectId === 'p1' ? projectRules : null),
          scratchRules: null,
          now: NOW,
        });
        expect(plan.scratch).toEqual([]);
        for (const candidate of plan.worktrees) {
          const users = rows.filter(
            (t) => !t.isScratch && folder(t.worktreePath) === folder(candidate.worktreePath),
          );
          expect(users.map((t) => t.id)).toEqual(candidate.threadIds);
          expect(users).toHaveLength(1);
          const [user] = users;
          expect(user).toMatchObject({
            projectId: 'p1',
            mode: 'worktree',
            runtime: 'local',
            provider: 'claude',
            managed: false,
            foreign: false,
          });
          expect(inUse(user)).toBe(false);
          expect(candidate.triggers.includes('inactive')).toBe(
            projectRules.inactiveDays !== null && quietFor(user, projectRules.inactiveDays),
          );
          expect([...candidate.triggers, ...candidate.conditional]).not.toEqual([]);
        }
        // Nothing is both named and kept.
        const kept = new Set(plan.skipped.map((s) => folder(s.path)));
        expect(plan.worktrees.filter((w) => kept.has(folder(w.worktreePath)))).toEqual([]);
      }),
      { numRuns: 1000 },
    );
  });

  test('a scratch folder it names is of an idle scratch thread of the user', () => {
    fc.assert(
      fc.property(threads, rules, (rows, scratchRules) => {
        const plan = planWorktreeCleanup({
          threads: rows,
          rulesFor: () => null,
          scratchRules,
          now: NOW,
        });
        expect(plan.worktrees).toEqual([]);
        for (const { threadId, triggers } of plan.scratch) {
          const named = rows.find((t) => t.id === threadId);
          expect(named).toMatchObject({ isScratch: true, foreign: false });
          expect(named && inUse(named)).toBe(false);
          expect(triggers).not.toEqual([]);
        }
      }),
      { numRuns: 1000 },
    );
  });
});
