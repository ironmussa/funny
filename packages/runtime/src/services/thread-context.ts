/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Centralizes the scratch-vs-normal-thread divergence. Every caller that
 * needs the working directory for a thread, or needs to decide whether git
 * operations are allowed, MUST go through this module — DO NOT inline
 * `if (thread.isScratch)` checks elsewhere.
 *
 * See: openspec/changes/scratch-threads/design.md (D3, D7).
 */

import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import type { PermissionMode } from '@funny/shared';
import { parseStageEnvironment } from '@funny/shared/contracts/factory-definition';
import {
  defaultSpawnMode,
  parseStoredToolPolicy,
  type StoredToolPolicy,
  type ToolPolicyId,
} from '@funny/shared/tool-policy';
import { isWorktreeRemoved } from '@funny/shared/worktree-state';
import { err, ok, type Result } from 'neverthrow';

import { isDesktopSandbox } from './desktop-automation/sandbox-desktop.js';
import { isAndroidSandbox } from './device-automation/sandbox-android.js';

export type ThreadContextError =
  | { kind: 'project-required'; message: string }
  | { kind: 'worktree-missing'; message: string };

export interface ResolveCwdProject {
  path: string;
}

export type ResolveThreadCwdInput = {
  id: string;
  isScratch?: boolean;
  userId: string;
  mode?: string | null;
  worktreePath?: string | null;
};

/**
 * Resolve the working directory the agent should run in for the given thread.
 *
 * - Scratch threads (`isScratch = true`) → `<userHome>/.funny/scratch/<userId>/<threadId>/`.
 * - Worktree threads (`mode === 'worktree'`) → `thread.worktreePath`.
 * - Local threads placed in an existing worktree (`worktreePath` set) → `thread.worktreePath`.
 * - Otherwise → `project.path`.
 */
/** True for the per-user proactive Pulse thread (`source === 'pulse'`). */
export function isPulseThread(thread: { source?: string | null } | null | undefined): boolean {
  return thread?.source === 'pulse';
}

export function resolveThreadCwd(
  thread: ResolveThreadCwdInput,
  project: ResolveCwdProject | null,
): Result<string, ThreadContextError> {
  if (thread.isScratch) {
    return ok(scratchPathFor(thread.userId, thread.id));
  }
  if (!project) {
    return err({
      kind: 'project-required',
      message: `Thread ${thread.id} is not scratch but has no project`,
    });
  }
  if (thread.mode === 'worktree') {
    if (!thread.worktreePath) {
      return err({
        kind: 'worktree-missing',
        message: `Worktree thread ${thread.id} has no worktreePath`,
      });
    }
    return ok(thread.worktreePath);
  }
  // A local thread started on a branch that another worktree already has
  // checked out runs in that worktree (`resolveLocalPlacement`, which checks
  // that the path is registered for the project).
  return ok(thread.worktreePath || project.path);
}

/**
 * True for a scratch thread (projectless, gitless). Use it for a decision that
 * is about the thread being scratch itself (ownership checks on a scratch-only
 * route, a spawned child inheriting its parent's kind); prefer a
 * capability predicate below when one names the axis.
 */
export function isScratchThread(thread: { isScratch?: boolean | null }): boolean {
  return !!thread.isScratch;
}

/**
 * Returns true when git/repo operations (diff, stage, commit, push, PR) are
 * available for the given thread. False for scratch threads — they have no
 * repo by design.
 *
 * Callers MUST use this helper rather than reading `thread.isScratch`
 * directly, so the rule stays in one place.
 */
export function canDoGitOps(thread: { isScratch?: boolean | null }): boolean {
  return !thread.isScratch;
}

/**
 * Returns true when the thread's agent starts with its project's secrets
 * (project-secrets). A scratch thread has no project, so nothing is asked; a
 * read-only agent only reads, so it is given none.
 */
export function receivesProjectSecrets(thread: {
  isScratch?: boolean;
  projectId?: string | null;
  readOnly?: number | boolean | null;
}): boolean {
  return !thread.isScratch && !!thread.projectId && !isReadOnlyThread(thread);
}

/**
 * Returns true for a thread whose agent may only read (`threads.read_only`,
 * set at creation: the issue factory's reviewer, triage and sentinel). Every
 * start of its agent is read-only (`readOnly` in `@funny/core`), and the
 * repository is fetched for it first, since its agent has no network.
 */
export function isReadOnlyThread(thread: { readOnly?: number | boolean | null }): boolean {
  return thread.readOnly === true || thread.readOnly === 1;
}

/** The thread field that holds the stored tool policy (`threads.tool_policy`, JSON). */
type ToolPolicyThread = { toolPolicy?: string | null };

/**
 * The tool policy stored on the thread when it was created (openspec
 * `agent-tool-policy`), or null for a thread from before the change, whose
 * Default policy is built from its owner's profile at each start. This module
 * is the only reader of the column: a call site uses the predicates below.
 */
export function toolPolicyOf(thread: ToolPolicyThread | undefined): StoredToolPolicy | null {
  return parseStoredToolPolicy(thread?.toolPolicy);
}

/** The policy's id; `default` for a thread without a stored policy. */
export function toolPolicyIdOf(thread: ToolPolicyThread | undefined): ToolPolicyId {
  return toolPolicyOf(thread)?.id ?? 'default';
}

/**
 * True for a thread whose policy lets its agent execute work itself. An
 * orchestrator only starts and follows threads.
 */
function executesWork(thread: ToolPolicyThread | undefined): boolean {
  return toolPolicyIdOf(thread) !== 'orchestrator';
}

/** The thread fields that decide which tools outside its sandbox an agent is offered. */
type ToolsThread = ToolPolicyThread & StageThread;

/** The thread field that holds what a factory stage allows its agent (`threads.stage_environment`). */
interface StageThread {
  stageEnvironment?: string | null;
}

/**
 * The hosts the commands of the thread's agent may reach, set by the factory
 * stage it works for (`stages.<step>.network`); undefined: not limited. A
 * read-only thread has no network at all, whatever a stage says.
 */
export function stageNetworkOf(
  thread: StageThread | undefined,
): { allow: readonly string[] } | undefined {
  return parseStageEnvironment(thread?.stageEnvironment)?.network;
}

/**
 * True for a thread held to a network policy. Its commands run in a sandbox,
 * and it is offered no tool that acts outside it: an MCP server, the browser,
 * and funny's own command tools have the runner's network.
 */
function hasLimitedNetwork(thread: StageThread | undefined): boolean {
  return stageNetworkOf(thread) !== undefined;
}

/** True when the thread's policy offers its agent the browser tools (`funny_browser`). */
export function offersBrowser(thread: ToolsThread | undefined): boolean {
  return executesWork(thread) && !hasLimitedNetwork(thread);
}

/** True when the thread's policy offers its agent the desktop tools (`funny_desktop`). */
export function offersDesktop(thread: ToolsThread | undefined): boolean {
  return executesWork(thread) && !hasLimitedNetwork(thread);
}

/** True when the thread's policy offers its agent the project's and the user's MCP servers. */
export function offersProjectMcp(thread: ToolsThread | undefined): boolean {
  return executesWork(thread) && !hasLimitedNetwork(thread);
}

/**
 * True when the thread's policy offers its agent funny's tools that run
 * something on the thread's checkout: `funny_run_command`, `funny_stop_command`,
 * `funny_run_checks` and `funny_move_to_worktree`.
 */
export function offersCommandTools(thread: ToolsThread | undefined): boolean {
  return executesWork(thread) && !hasLimitedNetwork(thread);
}

/** True when the thread's policy offers its agent the automation tools (`funny_automation_*`). */
export function offersAutomationTools(thread: ToolPolicyThread | undefined): boolean {
  return executesWork(thread);
}

/**
 * True when the thread's policy lets its agent ask its owner for a secret
 * (`funny_request_secret`). An orchestrator uses none: the thread it starts
 * asks for what it needs, and a `file` delivery is readable by the asking
 * thread only.
 */
export function offersSecretRequests(thread: ToolPolicyThread | undefined): boolean {
  return executesWork(thread);
}

/**
 * Returns true for a thread whose agent may schedule a deferred wake
 * (`funny_watch`). A thread of the issue factory (`threads.source = 'factory'`)
 * may not: its flow waits for external state with its own steps (`wait_ci`,
 * `review`), and a step is not over while its thread has a pending watcher, so
 * a watcher there only holds the run until it expires.
 */
export function canScheduleWakes(thread: { source?: string | null } | undefined): boolean {
  return thread?.source !== 'factory';
}

/**
 * Returns true for a thread whose agent may start another one
 * (`funny_spawn_thread`). A spawned thread gets its owner's Default policy, so
 * a thread held below it (an automation, its fork, or a start in `ask` mode)
 * would get back the shell and the edits it is denied.
 */
export function canSpawnThreads(
  thread: (ToolsThread & { source?: string | null }) | undefined,
  permissionMode: PermissionMode | undefined,
): boolean {
  // The new thread would have the secrets and the network its stage denies it.
  if (parseStageEnvironment(thread?.stageEnvironment)) return false;
  if (thread?.source === 'automation' || permissionMode === 'ask') return false;
  return toolPolicyOf(thread)?.limitedBy === undefined;
}

/**
 * Where a thread this one starts works when `funny_spawn_thread` names no mode
 * (openspec orchestrator-crew-wake, D2). A scratch thread has no git to branch.
 */
export function spawnedThreadMode(
  thread: (ToolPolicyThread & { isScratch?: boolean | null }) | undefined,
): 'local' | 'worktree' {
  if (!thread || isScratchThread(thread)) return 'local';
  return defaultSpawnMode(toolPolicyIdOf(thread));
}

/** The thread fields that decide whether the factory and automation tools are listed. */
type OwnerToolsThread = {
  isScratch?: boolean | null;
  projectId?: string | null;
  readOnly?: number | boolean | null;
  runtime?: string | null;
  source?: string | null;
};

/**
 * Returns true for a thread whose agent is offered the issue factory tools
 * (`funny_factory_*`): a thread in a project, not read-only, not a sandbox and
 * not one the factory started. It mirrors the thread-row refusals of the
 * server's `factoryToolAccess`, which stays the guard: this only keeps tools
 * the server would refuse out of the agent's tool list. An unknown thread is
 * offered none.
 */
export function canUseFactoryTools(thread: OwnerToolsThread | undefined): boolean {
  if (!thread || thread.isScratch || !thread.projectId) return false;
  if (isReadOnlyThread(thread) || thread.runtime === 'sandbox') return false;
  return thread.source !== 'factory';
}

/**
 * Returns true for a thread whose agent is offered `funny_factory_report_finding`
 * (openspec project-orchestrator-tools, D8): a thread the factory started that
 * may write, the one implementing a run, in its sandbox or not. A role thread
 * (triage, review) is read-only. The server finds the run from the thread's
 * row and stays the guard.
 */
export function canReportFindings(thread: OwnerToolsThread | undefined): boolean {
  if (!thread || thread.isScratch || !thread.projectId) return false;
  return thread.source === 'factory' && !isReadOnlyThread(thread);
}

/**
 * Returns true for a thread whose agent is offered the automation tools
 * (`funny_automation_*`): the factory tools' rule, and never a thread an
 * automation started. It mirrors the server's `automationToolAccess`.
 */
export function canUseAutomationTools(thread: OwnerToolsThread | undefined): boolean {
  return canUseFactoryTools(thread) && thread?.source !== 'automation';
}

/**
 * Returns true for a thread whose agent may operate the user's desktop
 * (`funny_desktop`). On the runner owner's own computer only a thread the owner
 * drives gets it: never an automation or a factory run (nobody watches them).
 * A sandbox thread runs on its own machine only, so there the desktop is the
 * one of a sandbox that has it (openspec sandbox-desktop-variants), whoever
 * started the thread. A read-only role (reviewer, triage, sentinel) gets none.
 */
export function canUseDesktop(
  thread:
    | { readOnly?: number | boolean | null; runtime?: string | null; source?: string | null }
    | undefined,
  desktopSandbox: boolean = isDesktopSandbox(),
): boolean {
  if (!thread || isReadOnlyThread(thread)) return false;
  if (thread.runtime === 'sandbox') return desktopSandbox;
  return (
    thread.source !== 'automation' &&
    thread.source !== 'factory' &&
    thread.source !== 'factory-setup'
  );
}

/**
 * Returns true for a thread whose agent may operate Android devices
 * (`funny_device`). On the owner's own computer the desktop's rule applies. A
 * sandbox thread runs on its own throwaway machine only, so there the device is
 * the Android of an `android` sandbox (openspec sandbox-variants), whoever
 * started the thread; a read-only role gets none.
 */
export function canUseDevice(
  thread: Parameters<typeof canUseDesktop>[0],
  androidSandbox: boolean = isAndroidSandbox(),
): boolean {
  if (thread?.runtime === 'sandbox') return androidSandbox && !isReadOnlyThread(thread);
  return canUseDesktop(thread);
}

/**
 * Returns true for a thread whose agent gets the `funny-artifact` command
 * (openspec form-artifacts): it publishes a page in the owner's name, so never
 * a read-only role or a sandbox. It mirrors the server's
 * `artifactAgentRefusal`, which stays the guard. An unknown thread gets none.
 */
export function canUseArtifactCommand(
  thread: { readOnly?: number | boolean | null; runtime?: string | null } | undefined,
): boolean {
  if (!thread) return false;
  return !isReadOnlyThread(thread) && thread.runtime !== 'sandbox';
}

/**
 * Returns true for a thread that runs in its own sandbox (thread-sandboxes).
 * Its checkout lives on the sandbox runner, so its git status is never the
 * project checkout's: it gets its own status key, and a project runner's bulk
 * status leaves it out.
 */
export function runsInSandbox(thread: { runtime?: string | null }): boolean {
  return thread.runtime === 'sandbox';
}

/**
 * Returns true for a worktree thread on this host that has no worktree
 * recorded: it was removed (a factory retry, an archive) or never set up. Its
 * checkout is NOT the project directory: a step that falls back to it runs on
 * the member's own checkout and branch. A sandbox thread works in its
 * sandbox's checkout and records no worktree path.
 */
export function hasNoWorktreeRecorded(thread: {
  mode?: string | null;
  worktreePath?: string | null;
  runtime?: string | null;
}): boolean {
  return thread.mode === 'worktree' && !thread.worktreePath && !runsInSandbox(thread);
}

/**
 * Returns true for a worktree thread whose checkout is gone: funny removed the
 * worktree and cleared its path (`isWorktreeRemoved`), or the recorded
 * `worktreePath` has no `.git` entry, because the worktree was removed outside
 * funny (`git worktree remove`, a deleted folder). A folder that something
 * recreated without `.git` counts as gone too: git would walk up to the
 * mount point and answer "not a git repository".
 */
export function isWorktreeCheckoutMissing(
  thread: {
    mode?: string | null;
    worktreePath?: string | null;
    runtime?: string | null;
    status?: string | null;
  },
  exists: (path: string) => boolean = existsSync,
): boolean {
  if (thread.mode !== 'worktree') return false;
  if (!thread.worktreePath) return isWorktreeRemoved(thread);
  return !exists(join(thread.worktreePath, '.git'));
}

/**
 * Returns true when the runner owns the thread's working directory and creates
 * it on demand (scratch threads). Project and worktree directories must
 * already exist — never mkdir them.
 */
export function hasLazyCwd(thread: { isScratch?: boolean }): boolean {
  return !!thread.isScratch;
}

/**
 * Derive (without persisting) the on-disk scratch directory for a thread.
 * The directory is created lazily on first agent spawn and removed on
 * thread delete — see `agent-lifecycle.ts` and `thread-service/update.ts`.
 *
 * Security L-1: enforce the path-traversal invariant at the boundary.
 * `userId` comes from Better Auth (nanoid-style) and `threadId` is
 * server-generated via `nanoid()`, so in practice neither contains `..`
 * or `/`. But this function is the single source of truth for the scratch
 * cwd, which becomes the trusted scope for browse / file / search routes
 * and the agent's working directory. An explicit regex makes the
 * invariant local and obvious — call sites no longer need to remember
 * that they're feeding it sanitised values.
 */
const SCRATCH_ID_RE = /^[A-Za-z0-9_-]+$/;

export function scratchPathFor(userId: string, threadId: string): string {
  if (!SCRATCH_ID_RE.test(userId)) {
    throw new Error(`scratchPathFor: userId failed shape check (got: ${JSON.stringify(userId)})`);
  }
  if (!SCRATCH_ID_RE.test(threadId)) {
    throw new Error(
      `scratchPathFor: threadId failed shape check (got: ${JSON.stringify(threadId)})`,
    );
  }
  return join(homedir(), '.funny', 'scratch', userId, threadId);
}

/**
 * Per-user directory NAME (not full path) for the temp assets root. Lives
 * under the OS tmpdir as `funny-<userId>`. The `userId` is the cross-user
 * isolation boundary — same invariant as scratch — so it must pass the shape
 * check before it becomes part of a trusted filesystem scope.
 */
export function tmpAssetsDirName(userId: string): string {
  if (!SCRATCH_ID_RE.test(userId)) {
    throw new Error(`tmpAssetsDirName: userId failed shape check (got: ${JSON.stringify(userId)})`);
  }
  return `funny-${userId}`;
}

/**
 * On-disk root for browser-previewable dev assets the agent generates OUTSIDE
 * any project tree (screenshots, renders, short clips) — `<os-tmpdir>/funny-<userId>/`.
 *
 * This is exposed to the agent as `FUNNY_ASSETS_DIR` and authorized for media
 * serving by `resolveProjectScope` in `routes/files.ts`. The directory is
 * created lazily (0700) on agent spawn; the OS tmpdir parent is world-writable,
 * so the mode matters and reads are still gated by the realpath/scope re-check
 * on every request.
 */
export function tmpAssetsPathFor(userId: string): string {
  return join(tmpdir(), tmpAssetsDirName(userId));
}
