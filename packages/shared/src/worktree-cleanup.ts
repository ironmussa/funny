/**
 * Storage cleanup (openspec `storage-cleanup`): the user's policy for removing
 * worktrees and scratch folders on their own, a project's override of it, and
 * the pure planner that turns the server's thread rows into the candidates a
 * runner checks and removes.
 *
 * Browser-safe: the client edits the policy with these schemas.
 *
 * The planner decides only what the server's rows can tell: inactivity,
 * settlement, active sessions and shared worktrees. What needs the checkout
 * (local changes, a merged pull request, commits beyond the default branch) is
 * decided by the runner, in the same request that removes.
 */
import { z } from 'zod';

import { type JsonValidationResult, parseStoredJson } from './json-validation.js';

/** What "Keep worktrees with local changes" protects. */
export const KEEP_LOCAL_CHANGES_MODES = [
  // Tracked edits and untracked files; ignored files (.env, build output) are not protected.
  'uncommitted',
  // Also ignored files, except anything under node_modules.
  'any-local-files',
  // Tracked edits only.
  'edited-tracked',
] as const;
export type KeepLocalChangesMode = (typeof KEEP_LOCAL_CHANGES_MODES)[number];

const days = z.number().int().min(0).max(3650);

/** The rules a cleanup applies: the user's own, or a project's custom ones. */
export const WorktreeCleanupRules = z.object({
  /** Remove after this many days without activity; `null` turns the rule off. */
  inactiveDays: days.min(1).nullable(),
  /** Remove this many days after the thread settled (0 = the next cleanup); `null` turns it off. */
  settledDays: days.nullable(),
  /** Remove a worktree whose pull request was merged (squash and rebase merges included). */
  mergedPrs: z.boolean(),
  /** Remove a settled or archived thread's worktree that has no commit beyond the default branch. */
  settledWithoutCommits: z.boolean(),
  keepLocalChanges: z.enum(KEEP_LOCAL_CHANGES_MODES),
});
export type WorktreeCleanupRules = z.infer<typeof WorktreeCleanupRules>;

/** The user's policy (Settings → Worktrees → Cleanup). */
export const WorktreeCleanupPolicy = WorktreeCleanupRules.extend({
  /** Automatic cleanup: on startup, when the policy changes, and hourly. Off by default. */
  enabled: z.boolean(),
  /** Remove a safe worktree once the last thread using it is deleted. */
  deleteWithThreads: z.boolean(),
  /** Remove a thread's safe worktree and branch when the thread is archived. On by default. */
  removeOnArchive: z.boolean(),
  /** Remove a thread's safe worktree and branch when the thread moves to Done. Off by default. */
  removeOnDone: z.boolean(),
  /** Apply the inactive and settled rules to scratch folders too. */
  includeScratch: z.boolean(),
});
export type WorktreeCleanupPolicy = z.infer<typeof WorktreeCleanupPolicy>;

export const DEFAULT_WORKTREE_CLEANUP_POLICY: WorktreeCleanupPolicy = {
  enabled: false,
  inactiveDays: 30,
  settledDays: 7,
  mergedPrs: true,
  settledWithoutCommits: true,
  keepLocalChanges: 'uncommitted',
  deleteWithThreads: true,
  removeOnArchive: true,
  removeOnDone: false,
  includeScratch: true,
};

/**
 * A stored policy (JSON): every field it lacks (a row saved before a field
 * was added) takes its default. An error when it cannot be read.
 */
export function parseStoredPolicy(raw: string): JsonValidationResult<WorktreeCleanupPolicy> {
  const parsed = parseStoredJson(WorktreeCleanupPolicy.partial(), raw, 'worktree cleanup policy');
  if (!parsed.ok) return parsed;
  return { ok: true, value: { ...DEFAULT_WORKTREE_CLEANUP_POLICY, ...parsed.value } };
}

/** A project's "Automatic worktree cleanup": Inherit, Off or Custom. */
export const ProjectWorktreeCleanup = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('inherit') }),
  z.object({ mode: z.literal('off') }),
  z.object({ mode: z.literal('custom'), rules: WorktreeCleanupRules }),
]);
export type ProjectWorktreeCleanup = z.infer<typeof ProjectWorktreeCleanup>;

export const INHERIT_PROJECT_CLEANUP: ProjectWorktreeCleanup = { mode: 'inherit' };

/**
 * The rules that apply to a project's worktrees, or null when none run.
 * A project's custom rules run even while the user's automatic cleanup is off
 * (the project opted in); `inherit` follows the user's switch.
 */
export function effectiveProjectRules(
  policy: WorktreeCleanupPolicy,
  project: ProjectWorktreeCleanup | null | undefined,
  options: { manual?: boolean } = {},
): WorktreeCleanupRules | null {
  const override = project ?? INHERIT_PROJECT_CLEANUP;
  if (override.mode === 'off') return null;
  if (override.mode === 'custom') return override.rules;
  if (!policy.enabled && !options.manual) return null;
  return policy;
}

// ── Planner ──────────────────────────────────────────────────────

/** A thread row as the planner needs it. */
export interface CleanupThreadRow {
  id: string;
  projectId: string | null;
  isScratch: boolean;
  mode: string;
  runtime: string;
  provider: string;
  status: string;
  archived: boolean;
  worktreePath: string | null;
  branch: string | null;
  updatedAt: string;
  completedAt: string | null;
  /** A worktree another funny feature manages (the issue factory's runs). */
  managed?: boolean;
  /** Another user's thread on the same worktree path: it counts for sharing only. */
  foreign?: boolean;
  /** A pending scheduled wake or a running background command on the thread. */
  hasEnabledSchedule?: boolean;
}

/** Why a worktree is removed. */
export const CLEANUP_TRIGGERS = [
  'inactive',
  'settled',
  'merged-pr',
  'no-commits',
  // The last thread using the worktree was deleted ("Delete worktrees with deleted threads").
  'thread-deleted',
  // The thread was archived ("Remove the worktree when a thread is archived").
  'thread-archived',
  // The thread moved to Done ("Remove the worktree when a thread moves to Done").
  'thread-done',
] as const;
export type CleanupTrigger = (typeof CLEANUP_TRIGGERS)[number];

/** Triggers the runner must confirm on the checkout before removing. */
export const CONDITIONAL_TRIGGERS: ReadonlySet<CleanupTrigger> = new Set([
  'merged-pr',
  'no-commits',
]);

export interface WorktreeCandidate {
  projectId: string;
  worktreePath: string;
  branch: string | null;
  threadIds: string[];
  /** Triggers that hold already (inactive, settled). */
  triggers: CleanupTrigger[];
  /** Triggers the runner confirms (merged pull request, no commits). */
  conditional: CleanupTrigger[];
  keepLocalChanges: KeepLocalChangesMode;
}

export interface ScratchCandidate {
  threadId: string;
  triggers: CleanupTrigger[];
}

/** Why the planner kept a worktree without asking the runner. */
export const PLAN_SKIP_REASONS = ['active-session', 'shared', 'managed'] as const;
export type PlanSkipReason = (typeof PLAN_SKIP_REASONS)[number];

export interface PlanSkip {
  projectId: string | null;
  path: string;
  threadIds: string[];
  reason: PlanSkipReason;
}

export interface CleanupPlan {
  worktrees: WorktreeCandidate[];
  scratch: ScratchCandidate[];
  skipped: PlanSkip[];
}

/** Statuses in which an agent or setup may still use the workspace. */
export const ACTIVE_THREAD_STATUSES: ReadonlySet<string> = new Set([
  'running',
  'waiting',
  'pending',
  'setting_up',
]);

/** Statuses of a thread whose agent finished. */
const SETTLED_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'stopped',
  'interrupted',
]);

const DAY_MS = 24 * 60 * 60 * 1000;

function timeOf(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

function lastActivity(thread: CleanupThreadRow): number {
  return Math.max(timeOf(thread.updatedAt) ?? 0, timeOf(thread.completedAt) ?? 0);
}

function isSettled(thread: CleanupThreadRow): boolean {
  return thread.archived || SETTLED_STATUSES.has(thread.status);
}

/** When the thread settled: its completion, else its last change (an archive). */
function settledAt(thread: CleanupThreadRow): number {
  return timeOf(thread.completedAt) ?? lastActivity(thread);
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** A worktree funny created on a local runner; sandboxes and external checkouts are not ours. */
function hasOwnWorktree(thread: CleanupThreadRow): thread is CleanupThreadRow & {
  projectId: string;
  worktreePath: string;
} {
  return (
    !thread.isScratch &&
    !!thread.projectId &&
    thread.mode === 'worktree' &&
    !!thread.worktreePath &&
    thread.runtime !== 'sandbox' &&
    thread.provider !== 'external'
  );
}

/** The time-based triggers that hold for every thread of a workspace. */
function timeTriggers(
  threads: CleanupThreadRow[],
  rules: Pick<WorktreeCleanupRules, 'inactiveDays' | 'settledDays'>,
  now: number,
): CleanupTrigger[] {
  const triggers: CleanupTrigger[] = [];
  if (
    rules.inactiveDays !== null &&
    threads.every((t) => now - lastActivity(t) >= rules.inactiveDays! * DAY_MS)
  ) {
    triggers.push('inactive');
  }
  if (
    rules.settledDays !== null &&
    threads.every((t) => isSettled(t) && now - settledAt(t) >= rules.settledDays! * DAY_MS)
  ) {
    triggers.push('settled');
  }
  return triggers;
}

type ScratchRules = Pick<WorktreeCleanupRules, 'inactiveDays' | 'settledDays'>;

/**
 * Every thread naming a worktree, whatever its project's rules: a worktree
 * shared with a thread of a project that does not clean up is still shared.
 */
function groupByWorktree(threads: CleanupThreadRow[]): Map<string, CleanupThreadRow[]> {
  const byPath = new Map<string, CleanupThreadRow[]>();
  for (const thread of threads) {
    if (!thread.worktreePath || thread.isScratch) continue;
    const key = normalizePath(thread.worktreePath);
    const list = byPath.get(key) ?? [];
    list.push(thread);
    byPath.set(key, list);
  }
  return byPath;
}

/** Why a worktree's threads keep it whatever the triggers, or null. */
function groupSkipReason(group: CleanupThreadRow[]): PlanSkipReason | null {
  if (group.some((t) => ACTIVE_THREAD_STATUSES.has(t.status) || t.hasEnabledSchedule)) {
    return 'active-session';
  }
  if (group.length > 1) return 'shared';
  if (group.some((t) => t.managed)) return 'managed';
  return null;
}

/** The triggers the runner checks on the checkout before it removes. */
function conditionalTriggers(
  group: CleanupThreadRow[],
  first: CleanupThreadRow,
  rules: WorktreeCleanupRules,
): CleanupTrigger[] {
  const conditional: CleanupTrigger[] = [];
  if (rules.mergedPrs && first.branch) conditional.push('merged-pr');
  if (rules.settledWithoutCommits && first.branch && group.every(isSettled)) {
    conditional.push('no-commits');
  }
  return conditional;
}

/** Plans one worktree: a candidate, a skip, or nothing. */
function planWorktreeGroup(
  plan: CleanupPlan,
  group: CleanupThreadRow[],
  rulesFor: (projectId: string) => WorktreeCleanupRules | null,
  now: number,
): void {
  const owned = group.filter((t) => !t.foreign).filter(hasOwnWorktree);
  if (owned.length === 0) return;
  const first = owned[0];
  const rules = rulesFor(first.projectId);
  if (!rules) return;
  const threadIds = group.map((t) => t.id);
  const reason = groupSkipReason(group);
  if (reason) {
    plan.skipped.push({ projectId: first.projectId, path: first.worktreePath, threadIds, reason });
    return;
  }
  const triggers = timeTriggers(group, rules, now);
  const conditional = conditionalTriggers(group, first, rules);
  if (triggers.length === 0 && conditional.length === 0) return;
  plan.worktrees.push({
    projectId: first.projectId,
    worktreePath: first.worktreePath,
    branch: first.branch,
    threadIds,
    triggers,
    conditional,
    keepLocalChanges: rules.keepLocalChanges,
  });
}

/** A scratch thread that may be judged by time: idle, not foreign, no schedule. */
function isIdleScratch(thread: CleanupThreadRow): boolean {
  return (
    !!thread.isScratch &&
    !thread.foreign &&
    !ACTIVE_THREAD_STATUSES.has(thread.status) &&
    !thread.hasEnabledSchedule
  );
}

/**
 * Plans one cleanup run. `rulesFor` answers the rules of a project (null: no
 * cleanup there); `scratchRules` those of scratch folders (null: skip them).
 */
export function planWorktreeCleanup(input: {
  threads: CleanupThreadRow[];
  rulesFor: (projectId: string) => WorktreeCleanupRules | null;
  scratchRules: ScratchRules | null;
  now: number;
}): CleanupPlan {
  const plan: CleanupPlan = { worktrees: [], scratch: [], skipped: [] };
  for (const group of groupByWorktree(input.threads).values()) {
    planWorktreeGroup(plan, group, input.rulesFor, input.now);
  }
  const scratchRules = input.scratchRules;
  if (scratchRules) {
    for (const thread of input.threads.filter(isIdleScratch)) {
      const triggers = timeTriggers([thread], scratchRules, input.now);
      if (triggers.length > 0) plan.scratch.push({ threadId: thread.id, triggers });
    }
  }
  return plan;
}

// ── Runner request and report ────────────────────────────────────

/** `POST /api/worktrees/auto-cleanup` body: one project's candidates. */
export const autoCleanupRequest = z.object({
  projectId: z.string().min(1),
  candidates: z
    .array(
      z.object({
        threadId: z.string().min(1).nullable(),
        worktreePath: z.string().min(1),
        branch: z.string().min(1).nullable(),
        triggers: z.array(z.enum(CLEANUP_TRIGGERS)),
        conditional: z.array(z.enum(CLEANUP_TRIGGERS)),
        keepLocalChanges: z.enum(KEEP_LOCAL_CHANGES_MODES),
        /**
         * Delete the branch with the worktree: the member asked for it when
         * deleting the thread, or the thread was archived or moved to Done.
         */
        deleteBranch: z.boolean().optional(),
      }),
    )
    .max(500),
  /** List the folders of the worktree base git does not register (never removed). */
  listOrphans: z.boolean().default(false),
});
export type AutoCleanupRequest = z.input<typeof autoCleanupRequest>;

/** Why the runner kept a candidate. */
export const KEEP_REASONS = [
  'local-changes',
  'not-merged',
  'has-commits',
  'contains-git-repo',
  'not-a-worktree',
  /** A turn of the thread's agent was open: it works in the worktree. */
  'agent-running',
  'failed',
] as const;
export type KeepReason = (typeof KEEP_REASONS)[number];

export const autoCleanupResult = z.object({
  removed: z.array(
    z.object({
      path: z.string(),
      threadId: z.string().nullable(),
      triggers: z.array(z.enum(CLEANUP_TRIGGERS)),
      branchDeleted: z.boolean(),
    }),
  ),
  kept: z.array(
    z.object({
      path: z.string(),
      threadId: z.string().nullable(),
      reason: z.enum(KEEP_REASONS),
      detail: z.string().optional(),
    }),
  ),
  orphaned: z.array(z.string()),
});
export type AutoCleanupResult = z.infer<typeof autoCleanupResult>;

/** `POST /api/threads/scratch-cleanup` body. */
export const scratchCleanupRequest = z.object({
  candidates: z
    .array(z.object({ threadId: z.string().min(1), triggers: z.array(z.enum(CLEANUP_TRIGGERS)) }))
    .max(500),
});
export type ScratchCleanupRequest = z.input<typeof scratchCleanupRequest>;

const workspaceKind = z.enum(['worktree', 'scratch']);

/** One cleanup run, as the settings page shows it (stored as the user's last report). */
export const CleanupReport = z.object({
  startedAt: z.string(),
  finishedAt: z.string(),
  trigger: z.enum(['startup', 'hourly', 'settings-changed', 'manual']),
  removed: z.array(
    z.object({
      kind: workspaceKind,
      projectId: z.string().nullable(),
      path: z.string(),
      threadId: z.string().nullable(),
      triggers: z.array(z.enum(CLEANUP_TRIGGERS)),
    }),
  ),
  kept: z.array(
    z.object({
      kind: workspaceKind,
      projectId: z.string().nullable(),
      path: z.string(),
      threadIds: z.array(z.string()),
      reason: z.enum([...PLAN_SKIP_REASONS, ...KEEP_REASONS]),
      detail: z.string().optional(),
    }),
  ),
  orphaned: z.array(z.object({ projectId: z.string(), path: z.string() })),
  /** Projects whose runner could not be asked. */
  errors: z.array(z.object({ projectId: z.string().nullable(), message: z.string() })),
});
export type CleanupReport = z.infer<typeof CleanupReport>;
