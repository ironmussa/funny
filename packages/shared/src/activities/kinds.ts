/**
 * The kinds of background activity (track-background-activities, design D3).
 *
 * Each kind declares the schema of the input it records. The server parses an
 * activity's input with it when the activity starts; zod's default object
 * parsing drops undeclared fields, so a stray token never reaches the row. The
 * client reads the same schemas when it refills a form to retry.
 *
 * Browser-safe: zod only.
 *
 * Each kind also declares (track-funny-actions, design D5), statically:
 * - `destructive`: the panel marks its rows;
 * - `record`: `always`, or `on-failure` for routine actions whose successful
 *   runs leave no row (they are recorded only through `recordActivity`). A
 *   destructive kind always records.
 *
 * To add a kind: declare it here, wrap the operation with the runner's
 * `trackActivity` / `recordActivity` (or the server's `trackServerActivity` /
 * `recordServerActivity`), and say what a click on its row opens in the
 * client's `lib/activity-target.ts` (`null` for nothing).
 */
import { z } from 'zod';

import type { Activity, ActivityEffect, ActivityEffectType, ActivityOrigin } from '../types.js';

/** Removes the user and password of a URL (`https://user:token@host/x` → `https://host/x`). */
export function stripUrlCredentials(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) return url;
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  } catch {
    // Not a URL git would read as one with credentials (scp-like `git@host:x`).
    return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, '$1');
  }
}

const cloneUrl = z
  .string()
  .max(2048)
  .transform((value) => stripUrlCredentials(value));

const branchName = z.string().max(512);

/** Why a workspace was cleaned up (design D2). */
export const WORKSPACE_CLEANUP_REASONS = [
  'thread-archived',
  // The thread moved to Done (storage-cleanup's "Remove the worktree when a thread moves to Done").
  'thread-done',
  'thread-deleted',
  'merged',
  'factory-merged',
  // A factory run that ended without a commit; removed only when nothing is lost.
  'factory-no-change',
  // A retried factory run: the old worktree held the run's branch; removed only when nothing is lost.
  'factory-retried',
  'factory-setup',
  'review-finished',
  // The run of an automation ended: its agent only read (openspec automation-workspace).
  'automation-ended',
  'manual',
  'setup-undone',
  // The storage cleanup's rules (openspec `storage-cleanup`).
  'auto-cleanup',
] as const;

export type WorkspaceCleanupReason = (typeof WORKSPACE_CLEANUP_REASONS)[number];

/** The most paths a `git.destructive` input keeps (the title says the total). */
export const GIT_DESTRUCTIVE_PATHS_MAX = 50;

export const ACTIVITY_KINDS = {
  'project.clone': {
    scope: 'none',
    destructive: false,
    record: 'always',
    input: z.object({
      cloneUrl,
      destinationPath: z.string().max(4096),
      name: z.string().max(256).optional(),
    }),
  },
  'worktree.setup': {
    scope: 'thread',
    destructive: false,
    record: 'always',
    input: z.object({
      branch: branchName.optional(),
      baseBranch: branchName.optional(),
    }),
  },
  'git.workflow': {
    scope: 'thread',
    destructive: false,
    record: 'always',
    input: z.object({
      action: z.enum([
        'commit',
        'amend',
        'commit-push',
        'commit-pr',
        'commit-merge',
        'push',
        'merge',
        'create-pr',
      ]),
    }),
  },
  'workspace.cleanup': {
    scope: 'project',
    destructive: true,
    record: 'always',
    input: z.object({
      reason: z.enum(WORKSPACE_CLEANUP_REASONS),
      branch: branchName.optional(),
      deleteBranch: z.boolean(),
    }),
  },
  'workspace.prune': {
    scope: 'project',
    destructive: true,
    record: 'always',
    input: z.object({}),
  },
  // A branch deleted from the commit graph's menu, locally or on origin. A
  // worktree removed with its branch is a `workspace.cleanup` instead.
  'branch.delete': {
    scope: 'project',
    destructive: true,
    record: 'always',
    input: z.object({
      branch: branchName,
      where: z.enum(['local', 'origin']),
      /** Commits only that branch had (local deletion of an unmerged branch). */
      unmergedCommits: z.number().int().min(0).optional(),
    }),
  },
  'checkout.switch': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      fromBranch: branchName.optional(),
      toBranch: branchName,
      stashed: z.boolean(),
      reason: z.enum(['thread-created', 'branch-checkout', 'merged']),
    }),
  },
  'sandbox.provision': {
    scope: 'thread',
    destructive: false,
    record: 'always',
    input: z.object({ connectionId: z.string().max(128) }),
  },
  'sandbox.stop': {
    scope: 'thread',
    destructive: false,
    record: 'on-failure',
    input: z.object({ reason: z.enum(['idle', 'requested']) }),
  },
  'sandbox.wake': {
    scope: 'thread',
    destructive: false,
    record: 'on-failure',
    input: z.object({}),
  },
  'sandbox.destroy': {
    scope: 'thread',
    destructive: true,
    record: 'always',
    input: z.object({
      reason: z.enum([
        'idle',
        'thread-deleted',
        'automation-ended',
        'reconciled',
        'released',
        'requested',
      ]),
      /** `owner/name` on GitHub, where the copy of the thread's work is. */
      repo: z.string().optional(),
    }),
  },
  'factory.merge': {
    scope: 'project',
    destructive: true,
    record: 'always',
    input: z.object({
      issueNumber: z.number().int().optional(),
      prNumber: z.number().int(),
    }),
  },
  // A member closed the pull request of a run that a newer run of its issue replaced.
  'factory.close-pr': {
    scope: 'project',
    destructive: true,
    record: 'always',
    input: z.object({
      issueNumber: z.number().int().optional(),
      prNumber: z.number().int(),
      /** The pull request of the run that replaced it, when it has one. */
      replacedBy: z.number().int().optional(),
    }),
  },
  'factory.disabled': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({ reason: z.enum(['access-lost']) }),
  },
  // A member's controls over one of their factory's runs.
  'factory.stop': {
    scope: 'project',
    // Stopping a run stops its agents.
    destructive: true,
    record: 'always',
    input: z.object({ issueNumber: z.number().int().optional() }),
  },
  'factory.retry': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({ issueNumber: z.number().int().optional() }),
  },
  // A run that ended with no change, or was stopped, marked as done by a member.
  'factory.mark-done': {
    scope: 'project',
    // Only the run's state changes; nothing on GitHub or in a checkout.
    destructive: false,
    record: 'always',
    input: z.object({ issueNumber: z.number().int().optional() }),
  },
  // A run put on hold by a member (or an agent asked to): its issue gets the
  // on-hold label in place of the factory's trigger label.
  'factory.hold': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({ issueNumber: z.number().int().optional() }),
  },
  // A run on hold released: back in the queue, triaged again.
  'factory.release': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({ issueNumber: z.number().int().optional() }),
  },
  // A parked too-large run split into its parts' issues by a member.
  'factory.split': {
    scope: 'project',
    // It opens issues on GitHub and takes the label off the parent.
    destructive: false,
    record: 'always',
    input: z.object({ issueNumber: z.number().int().optional() }),
  },
  'factory.approve-merge': {
    scope: 'project',
    // The merge it allows is recorded as its own `factory.merge`.
    destructive: false,
    record: 'always',
    input: z.object({
      issueNumber: z.number().int().optional(),
      sha: z.string().max(64).optional(),
    }),
  },
  // A member approved a run's spec draft (openspec factory-spec-stage): the run goes back to the queue.
  'factory.spec_approved': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      issueNumber: z.number().int().optional(),
      revision: z.number().int().nonnegative().optional(),
    }),
  },
  // A member reopened a run's spec: the approval is dropped and the spec writer revises it.
  'factory.spec_reopened': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({ issueNumber: z.number().int().optional() }),
  },
  // A member's merge approval moved to another commit of the pull request
  // (openspec factory-approval-survives-integration): recorded for the approver.
  'factory.approval-moved': {
    scope: 'project',
    // The merge it allows is recorded as its own `factory.merge`.
    destructive: false,
    record: 'always',
    input: z.object({
      issueNumber: z.number().int().optional(),
      from: z.string().max(64),
      to: z.string().max(64),
      change: z.enum(['same', 'adjustment']),
      lines: z.number().int().min(0),
      files: z.array(z.string()).max(20),
      /** Of `files`, the ones the base brought (openspec factory-approval-follows-base-code). */
      baseFiles: z.array(z.string()).max(20).optional(),
    }),
  },
  // An issue whose work went to other issues (split, or tracked by existing
  // ones), closed by the factory once every one of them was closed.
  'factory.close_parent': {
    scope: 'project',
    // It closes an issue on GitHub; reopening it undoes that.
    destructive: false,
    record: 'always',
    input: z.object({
      issueNumber: z.number().int(),
      parts: z.array(z.number().int()).max(100),
    }),
  },
  // A member sent issues to their factory: checked on GitHub, then queued.
  'factory.send': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      issueNumbers: z.array(z.number().int()).max(100),
      flowName: z.string().max(64),
    }),
  },
  // A factory run's checks that a GitHub limit (Actions budget, artifact
  // storage, billing) kept from running, re-run by the factory on GitHub.
  'factory.ci_rerun': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      issueNumber: z.number().int().optional(),
      prNumber: z.number().int(),
      checks: z.array(z.string().max(256)).max(20),
    }),
  },
  // The failed checks of a red base branch, run again by the factory before it
  // looks for the merge that broke it (openspec factory-flaky-base-recheck).
  'factory.base_recheck': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      branch: z.string().max(256),
      sha: z.string().max(64),
      checks: z.array(z.string().max(256)).max(20),
    }),
  },
  // The issue of a test that failed on a base branch and passed when run again:
  // opened, or commented on when it exists.
  'factory.flaky_issue': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({ issueNumber: z.number().int().optional(), test: z.string().max(400) }),
  },
  // flow-triggers: a schedule occurrence that started no run.
  'factory.trigger_skipped': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      triggerId: z.string().max(128),
      flowName: z.string().max(64),
      due: z.string().max(64),
    }),
  },
  // factory-lanes (D4): one transition of a lane's sync state machine.
  'factory.lane_sync': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      lane: z.string().max(128),
      branch: z.string().max(256),
      event: z.enum([
        'start',
        'clean',
        'nothing',
        'merged',
        'conflict',
        'red',
        'again',
        'resolved',
        'fail',
        'retry',
        'settle',
      ]),
      to: z.enum(['idle', 'merging', 'resolving', 'checking', 'needs_human']),
      prNumber: z.number().int().optional(),
    }),
  },
  // factory-lanes (D8): a lane's final pull request opened, or marked finished once merged;
  // or, when "Finish into" lacks the lane's base, a pick that conflicted went to the
  // agent (`resolving`) or to a person (`needs_human`).
  'factory.finish_lane': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      lane: z.string().max(128),
      branch: z.string().max(256),
      base: z.string().max(256).optional(),
      prNumber: z.number().int().optional(),
      stage: z.enum(['opened', 'finished', 'resolving', 'needs_human']),
    }),
  },
  // factory-delivery (D5, D6): a review comment on a lane's finish pull request opened a
  // follow-up issue (`opened`), or the finish pull request was rebuilt once those issues'
  // runs merged into the lane (`rebuilt`).
  'factory.lane_review_follow_up': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      lane: z.string().max(128),
      prNumber: z.number().int(),
      stage: z.enum(['opened', 'rebuilt']),
      issue: z.number().int().optional(),
      issues: z.array(z.number().int()).max(50).optional(),
      sourceIssue: z.number().int().nullable().optional(),
    }),
  },
  // factory-flow-bootstrap (D4): direct commit & push of generated flow config to the default branch.
  'factory.setup_push': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      setupId: z.string().max(128),
      flowName: z.string().max(128),
      branch: branchName,
      variant: z.enum(['rules', 'opt-out']),
      commitSha: z.string().max(64).optional(),
    }),
  },
  // factory-flow-bootstrap (D4): fallback pull request opened when the default branch rejected direct push.
  'factory.setup_pr': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      setupId: z.string().max(128),
      flowName: z.string().max(128),
      branch: branchName,
      base: branchName,
      prNumber: z.number().int().optional(),
    }),
  },
  'agents.stopped': {
    scope: 'project',
    destructive: true,
    record: 'always',
    input: z.object({ reason: z.enum(['runner-binding-changed', 'runner-revoked']) }),
  },
  // track-user-and-scheduled-actions (design D7).
  'automation.unscheduled': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({ automationId: z.string().max(128), schedule: z.string().max(256) }),
  },
  // repo-automations (D8): what a change of its file changed for its owner.
  'automation.definition_changed': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      automationId: z.string().max(128),
      path: z.string().max(400),
      fields: z.array(z.string().max(32)).max(20),
    }),
  },
  'automation.save_to_repository': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({ automationId: z.string().max(128), path: z.string().max(400) }),
  },
  'automation.skipped': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({ automationId: z.string().max(128), runningSince: z.string().max(64) }),
  },
  // The permanent issue of an automation, closed once all its sub-issues were.
  'automation.close_parent': {
    scope: 'project',
    // It closes an issue on GitHub; the next finding opens it again.
    destructive: false,
    record: 'always',
    input: z.object({ automationId: z.string().max(128), issueNumber: z.number().int() }),
  },
  // project-orchestrator-tools: an agent's write to an issue of its project's
  // repository, as the thread's owner. The thread names who asked; the bounds
  // per thread and hour are counted from these rows.
  'agent.issue_create': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      issueNumber: z.number().int().optional(),
      findingId: z.string().max(128).optional(),
    }),
  },
  'agent.issue_comment': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({ issueNumber: z.number().int() }),
  },
  'agent.issue_update': {
    scope: 'project',
    destructive: false,
    record: 'always',
    input: z.object({
      issueNumber: z.number().int(),
      changes: z.array(z.string().max(128)).max(40),
    }),
  },
  'github.write': {
    scope: 'project',
    destructive: true,
    record: 'always',
    input: z.object({
      action: z.enum([
        'pr-merge',
        'pr-revert-file',
        'repo-publish',
        'issue-delete',
        'issue-label',
        'issue-bulk',
        'run-delete',
        'pr-bulk',
      ]),
      prNumber: z.number().int().optional(),
      runId: z.number().int().optional(),
      filePath: z.string().max(1024).optional(),
      repo: z.string().max(256).optional(),
    }),
  },
  'git.destructive': {
    scope: 'project',
    destructive: true,
    record: 'always',
    input: z.object({
      action: z.enum(['discard', 'reset-hard', 'stash-drop', 'rewind', 'restore']),
      paths: z
        .array(z.string().max(1024))
        .transform((paths) => paths.slice(0, GIT_DESTRUCTIVE_PATHS_MAX))
        .optional(),
      fromHead: z.string().max(64).optional(),
      toHead: z.string().max(64).optional(),
      stashIndex: z.number().int().min(0).optional(),
      messageId: z.string().max(128).optional(),
    }),
  },
  // thread-to-thread-messages: a message an agent sent to another thread of its
  // owner, from accepted until delivered, discarded or failed. A held message
  // may wait for days, so a server restart does not interrupt it.
  'thread.message': {
    scope: 'thread',
    destructive: false,
    record: 'always',
    survivesRestart: true,
    input: z.object({
      fromThreadId: z.string().max(128),
      toThreadId: z.string().max(128),
    }),
  },
  // track-pipeline-runs: a review pipeline run started by a commit.
  // The runner downloads agent-browser's Chrome on first use (openspec `agent-browser-engine`, D8).
  'browser.install': {
    scope: 'none',
    destructive: false,
    record: 'always',
    input: z.object({ version: z.string().max(64) }),
  },
  'pipeline.run': {
    scope: 'thread',
    destructive: true,
    record: 'always',
    input: z.object({
      pipelineId: z.string().max(128),
      commitSha: z.string().max(64).optional(),
    }),
  },
} as const satisfies Record<
  string,
  {
    scope: 'none' | 'project' | 'thread';
    destructive: boolean;
    record: 'always' | 'on-failure';
    /** A server activity of this kind is not interrupted by a server restart. */
    survivesRestart?: true;
    input: z.ZodType;
  }
>;

export type ActivityKind = keyof typeof ACTIVITY_KINDS;

export type ActivityInput<K extends ActivityKind> = z.output<(typeof ACTIVITY_KINDS)[K]['input']>;

export function isActivityKind(kind: string): kind is ActivityKind {
  return Object.hasOwn(ACTIVITY_KINDS, kind);
}

/** An activity as a runner or a server caller reports it: its kind and its still unchecked input. */
export interface ReportedActivityInput {
  kind: string;
  input?: unknown;
}

/**
 * Validates an activity input against its kind. Returns the stripped input, or
 * null for an unknown kind or an input that does not match.
 */
export function parseActivityInput({
  kind,
  input,
}: ReportedActivityInput): Activity['input'] | null {
  if (!isActivityKind(kind)) return null;
  const parsed = ACTIVITY_KINDS[kind].input.safeParse(input ?? {});
  return parsed.success ? parsed.data : null;
}

/** True for a kind whose successful runs leave no activity (design D5). */
export function recordsOnlyFailures(kind: string): boolean {
  return isActivityKind(kind) && ACTIVITY_KINDS[kind].record === 'on-failure';
}

/** The kinds a server restart leaves running: they wait on a person, not on the process. */
export const KINDS_SURVIVING_RESTART: readonly ActivityKind[] =
  // SAFETY: ACTIVITY_KINDS is a literal object, so its own keys are exactly ActivityKind.
  (Object.keys(ACTIVITY_KINDS) as ActivityKind[]).filter(
    (kind) => 'survivesRestart' in ACTIVITY_KINDS[kind],
  );

/** True for a kind the panel marks as destructive; false for an unknown kind. */
export function isDestructiveKind(kind: string): boolean {
  return isActivityKind(kind) && ACTIVITY_KINDS[kind].destructive;
}

// ── Origin and effects (design D4) ────────────────────────────────────────

export const ACTIVITY_ORIGINS = [
  'user',
  'implicit',
  'system',
] as const satisfies readonly ActivityOrigin[];

export function isActivityOrigin(value: unknown): value is ActivityOrigin {
  return typeof value === 'string' && ACTIVITY_ORIGINS.some((origin) => origin === value);
}

export const ACTIVITY_EFFECTS = [
  'worktree-removed',
  'branch-deleted',
  'command-stopped',
  'terminal-closed',
  'directory-removed',
  'branch-checked-out',
  'changes-stashed',
  'sandbox-stopped',
  'sandbox-destroyed',
  'pr-merged',
  'pr-closed',
  'pr-reopened',
  'pr-updated',
  'remote-branch-deleted',
  'agent-stopped',
  'factory-disabled',
  'repo-published',
  'issue-deleted',
  'issue-labeled',
  'issue-closed',
  'issue-reopened',
  'issue-updated',
  'workflow-run-deleted',
  'file-reverted',
  'changes-discarded',
  'commits-reset',
  'stash-dropped',
  'code-rewound',
  'snapshot-saved',
  'commit-created',
] as const satisfies readonly ActivityEffectType[];

/** The most effects an activity keeps, and the longest name of one. */
export const ACTIVITY_EFFECTS_MAX = 20;
export const ACTIVITY_EFFECT_TARGET_MAX = 512;

const effectSchema = z.object({
  effect: z.enum(ACTIVITY_EFFECTS),
  target: z.string(),
});

/** An activity report whose `effects` field is still unchecked. */
export interface ReportedActivityEffects {
  effects?: unknown;
}

/**
 * Keeps the well-formed effects of a reported list: unknown effects and extra
 * fields are dropped, the list is capped at 20 and each target at 512
 * characters. Anything that is not a list reads as null.
 */
export function parseActivityEffects({
  effects: raw,
}: ReportedActivityEffects): ActivityEffect[] | null {
  if (!Array.isArray(raw)) return null;
  const effects: ActivityEffect[] = [];
  for (const item of raw) {
    if (effects.length >= ACTIVITY_EFFECTS_MAX) break;
    const parsed = effectSchema.safeParse(item);
    if (!parsed.success) continue;
    effects.push({
      effect: parsed.data.effect,
      target: parsed.data.target.slice(0, ACTIVITY_EFFECT_TARGET_MAX),
    });
  }
  return effects;
}

/** The longest title and error text an activity records. */
export const ACTIVITY_TITLE_MAX = 200;
export const ACTIVITY_ERROR_MAX = 4000;
export const ACTIVITY_STEP_MAX = 200;
