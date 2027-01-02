import type { GitStatusInfo, Thread } from '@funny/shared';
import { isWorktreeRemoved } from '@funny/shared/worktree-state';

/**
 * Single source of truth for scratch-vs-normal thread divergence on the
 * client. Mirrors `packages/runtime/src/services/thread-context.ts`.
 *
 * EVERY UI component, store, or hook that needs to behave differently for
 * scratch threads MUST go through one of these predicates — DO NOT inline
 * `if (thread.isScratch)` checks elsewhere. When you discover a new axis of
 * divergence, add the predicate here so the rule stays discoverable.
 *
 * See: packages/client/CLAUDE.md → "Scratch threads" section.
 */

type ThreadLike = Pick<Thread, 'isScratch'> | null | undefined;
type ThreadGitContextLike =
  | (Pick<Thread, 'isScratch' | 'projectId'> &
      Partial<Pick<Thread, 'mode' | 'worktreePath' | 'runtime'>> & { optimistic?: true })
  | null
  | undefined;
type ThreadRewindLike = Pick<Thread, 'fileCheckpointingEnabled'> | null | undefined;

// ── Identity ─────────────────────────────────────────────────────

/** A thread row, or a loaded payload that may carry the unconfirmed flag. */
type UnconfirmedLike = Thread | { optimistic?: true } | null | undefined;

/**
 * True for a thread the client is creating under the id it chose, before the
 * server confirmed it (openspec `optimistic-thread-create`). The server does
 * not know it yet, so nothing may send a request about it: no follow-up,
 * stop, share, thread actions or git.
 */
export function isUnconfirmedThread(thread: UnconfirmedLike): boolean {
  return !!thread && 'optimistic' in thread && thread.optimistic === true;
}

/** True for scratch threads (projectless, gitless). */
export function isScratch(thread: ThreadLike): boolean {
  return !!thread?.isScratch;
}

/** True for the per-user proactive Pulse thread (`/pulse`). */
export function isPulse(thread: { source?: string | null } | null | undefined): boolean {
  return thread?.source === 'pulse';
}

/**
 * True when the thread's agent runs in its own sandbox (thread-sandboxes): its
 * runner, checkout and model credential live there, not on the project's
 * runner, so project-runner readiness checks do not apply to it.
 */
export function runsInSandbox(thread: { runtime?: string | null } | null | undefined): boolean {
  return thread?.runtime === 'sandbox';
}

/**
 * A sandbox thread whose setup failed before its agent ever started (no
 * session). It keeps showing its setup steps, and the next message the user
 * writes retries the sandbox instead of going to a runner.
 */
/**
 * A sandbox thread's agent holds a token for the thread's repository
 * (sandbox-github-app-tokens), so a `steer` sharee can act on that repository
 * through the agent. The share dialog warns about it.
 */
export function steerReachesRepository(
  thread: { runtime?: string | null } | null | undefined,
): boolean {
  return runsInSandbox(thread);
}

/**
 * A project thread's agent starts with the project's secrets, the owner's
 * personal ones included (project-secrets), so a `steer` sharee can reach them
 * through the agent. Scratch threads have no project, hence no secrets. The
 * share dialog warns about it.
 */
export function steerReachesProjectSecrets(thread: ThreadGitContextLike): boolean {
  return !!thread && !isScratch(thread) && !!thread.projectId;
}

/**
 * Whether a `steer` sharee reaches the MCP servers the owner signed in to
 * (mcp-sign-in-for-every-agent): a sandbox's agent is not given them.
 */
export function steerReachesMcpSignIns(thread: ThreadGitContextLike): boolean {
  return steerReachesProjectSecrets(thread) && !runsInSandbox(thread);
}

export function sandboxSetupFailed(
  thread:
    | {
        runtime?: string;
        status?: string;
        sessionId?: string | null;
        contextRecoveryReason?: string | null;
      }
    | null
    | undefined,
): boolean {
  // A recovery reason without a session: its agent has run, in an earlier sandbox.
  return (
    runsInSandbox(thread) &&
    thread?.status === 'failed' &&
    !thread.sessionId &&
    !thread.contextRecoveryReason
  );
}

/**
 * Whether a busy (running / setting up) thread may be deleted. Deleting a
 * sandbox thread destroys its machine, which also ends its agent; a local
 * thread must be stopped first so no agent process is left behind.
 */
export function canDeleteWhileBusy(thread: { runtime?: string } | null | undefined): boolean {
  return runsInSandbox(thread);
}

/**
 * True when the thread works in a checkout of its own — a worktree, or its
 * sandbox's clone — so its current branch is the thread's, never the local
 * project checkout's.
 */
export function hasOwnCheckout(
  thread: { mode?: string; runtime?: string } | null | undefined,
): boolean {
  return thread?.mode === 'worktree' || runsInSandbox(thread);
}

/**
 * Whether "open in editor" / "open directory" make sense for the thread: they
 * open the path on the user's own machine, where a sandbox thread's checkout
 * does not live.
 */
export function canOpenOnHost(thread: { runtime?: string } | null | undefined): boolean {
  return !runsInSandbox(thread);
}

/**
 * A thread the issue factory started for one step of a run. Its view shows
 * the run (step chain, state, why it failed) above the conversation.
 */
export function isFactoryThread(thread: { source?: string } | null | undefined): boolean {
  return thread?.source === 'factory';
}

/**
 * The thread of an automation's run. Its row carries `source: 'automation'`;
 * `automationId` is not a thread column, so list rows never have it.
 */
function isAutomationThread(
  thread: { source?: string; automationId?: string | null } | null | undefined,
): boolean {
  return thread?.source === 'automation' || !!thread?.automationId;
}

/**
 * True for a thread no person started: the issue factory's, or an
 * automation's run. The sidebar leaves them out; they live in the factory
 * queue and the automation inbox, and the search view's origin filter.
 */
export function isAutomatedThread(
  thread: { source?: string; automationId?: string | null } | null | undefined,
): boolean {
  return isFactoryThread(thread) || isAutomationThread(thread);
}

// ── Capability predicates ────────────────────────────────────────

/**
 * Mirrors runtime's `canDoGitOps`. Use to gate every git-related UI
 * affordance: review pane, diff stats, commit/push/PR buttons, branch
 * controls, etc. Scratch threads always return false.
 */
export function canDoGitOps(thread: ThreadLike): boolean {
  if (!thread) return false;
  return !thread.isScratch;
}

/**
 * Whether the sidebar powerline breadcrumb (project → baseBranch → branch)
 * should render for a thread row. Scratch threads have no project/branch
 * even if older DB rows carry stale branch values.
 */
export function canShowPowerline(thread: ThreadLike): boolean {
  return canDoGitOps(thread);
}

/**
 * Whether the "Convert to worktree" / "Create branch" header affordances
 * should appear. Scratch threads cannot have worktrees by design; threads
 * already in worktree mode cannot be re-converted.
 */
export function canConvertToWorktree(
  thread: Pick<Thread, 'isScratch' | 'mode'> | null | undefined,
): boolean {
  if (!thread) return false;
  return !thread.isScratch && thread.mode !== 'worktree';
}

/**
 * Whether to issue git-status API calls for this thread. Scratch threads
 * have no working tree — the runtime rejects with 400, so we skip the
 * request entirely at the client chokepoint.
 */
export function canFetchGitStatus(
  thread: (Pick<Thread, 'isScratch'> & { optimistic?: true }) | null | undefined,
): boolean {
  return canDoGitOps(thread) && !isUnconfirmedThread(thread);
}

/**
 * A thread whose agent only reads, for life: an automation's, or one of the
 * factory's readers. Work on what it found goes to a new thread. Not the
 * access of a sharee, which is `isReadOnlyShare`.
 */
export function isReadOnlyThread(thread: Pick<Thread, 'readOnly'> | null | undefined): boolean {
  return thread?.readOnly === true;
}

/**
 * A thread moved to Done: its work is over. Its powerline is dimmed for as long
 * as it stays there, and a worktree removed with the move (`removeOnDone`) is
 * expected, not a missing worktree to report.
 */
export function isDoneThread(thread: Pick<Thread, 'stage'> | null | undefined): boolean {
  return thread?.stage === 'done';
}

/**
 * Whether a thread's row follows the GitHub Actions runs of its branch: a
 * thread with git whose branch has an open pull request and that is not done.
 * A thread on the base branch (no pull request) would show the base's CI.
 */
export function followsActionRuns(
  thread: Pick<Thread, 'isScratch' | 'projectId' | 'stage' | 'branch'> | null | undefined,
  status: Pick<GitStatusInfo, 'prState'> | null | undefined,
): boolean {
  if (!thread?.branch || !thread.projectId || isDoneThread(thread)) return false;
  return canDoGitOps(thread) && status?.prState === 'OPEN';
}

/** A thread's fields that say whether its worktree is there. */
type WorktreeThreadLike =
  | (Partial<Pick<Thread, 'mode' | 'isScratch' | 'runtime' | 'status'>> & {
      worktreePath?: string | null;
    })
  | null
  | undefined;

/**
 * Whether the thread's worktree checkout no longer exists (openspec
 * `missing-worktree-state`): funny removed it and cleared the thread's path
 * (`isWorktreeRemoved`, from the row alone), or the runner answered its git
 * status as missing. The one place the client decides it: the composer and the
 * git panels read this. Also for a done thread: it can take no message either.
 */
export function isWorktreeMissing(
  thread: WorktreeThreadLike,
  status: Pick<GitStatusInfo, 'worktreeMissing'> | null | undefined,
): boolean {
  if (!thread || thread.mode !== 'worktree' || !canDoGitOps(thread)) return false;
  return isWorktreeRemoved(thread) || !!status?.worktreeMissing;
}

/**
 * Whether the thread's row reports its checkout as missing, in place of its
 * git numbers: only one that went away behind funny's back. A worktree funny
 * removed itself (a cleanup, a move to Done) is expected: the row keeps its
 * pull request.
 */
export function rowReportsMissingWorktree(
  thread: Thread,
  status: Pick<GitStatusInfo, 'worktreeMissing'> | null | undefined,
): boolean {
  if (isDoneThread(thread) || isWorktreeRemoved(thread)) return false;
  return isWorktreeMissing(thread, status);
}

/**
 * Whether git history/graph calls are valid for this thread. Unlike status,
 * history endpoints resolve the owning project before reading git data, so a
 * projectless scratch/draft thread must be treated as "no git context". A
 * thread the server has not confirmed yet would be answered "Thread not found".
 */
export function canLoadGitHistory(thread: ThreadGitContextLike): boolean {
  if (!thread?.projectId) return false;
  if (isUnconfirmedThread(thread) || isWorktreeBeingPrepared(thread)) return false;
  return canDoGitOps(thread);
}

/**
 * A local worktree thread whose worktree is still being created: it has no
 * `worktreePath` until setup completes, and the runner refuses its git reads
 * until then ("Worktree thread … has no worktreePath"). A sandbox thread's
 * checkout lives in its sandbox, so its row may carry no path.
 */
function isWorktreeBeingPrepared(thread: NonNullable<ThreadGitContextLike>): boolean {
  return thread.mode === 'worktree' && !thread.worktreePath && !runsInSandbox(thread);
}

/**
 * Whether a send first makes the thread's worktree: a backlog thread that never
 * started. It goes through `setting_up`, as the runner's `firstWorktreeBranch`
 * decides; shown as `running` it would read as a thread whose worktree is gone.
 */
export function sendMakesWorktree(thread: Thread): boolean {
  return thread.status === 'idle' && !!thread.branch && isWorktreeBeingPrepared(thread);
}

/**
 * Whether the thread has a captured Git checkpoint to rewind to. Rewind is
 * funny-native (runtime `git-checkpoints.ts`), so every provider supports it.
 */
export function canRewindCode(thread: ThreadRewindLike): boolean {
  return !!thread?.fileCheckpointingEnabled;
}

/** Fork-and-rewind restores the same checkpoint, so it has the same requirement. */
export function canForkAndRewindCode(thread: ThreadRewindLike): boolean {
  return canRewindCode(thread);
}

// ── External Claude Code sessions ────────────────────────────────

/**
 * True for thread shells synced from an external Claude Code CLI session
 * (`~/.claude/projects` JSONL). These rows are created WITHOUT messages by
 * `syncExternalClaudeSessionThreads` and must be hydrated via
 * `api.importExternalClaudeSession` the first time they are opened —
 * otherwise the thread view renders only the "Task completed" card.
 * The thread-data machine performs that hydration on load; sidebar delete
 * uses this predicate to also dismiss the session on the runner.
 */
export function isExternalClaudeShell(
  thread: Pick<Thread, 'createdBy' | 'sessionId' | 'externalRequestId'> | null | undefined,
): boolean {
  return (
    thread?.createdBy === 'external' &&
    !!thread.sessionId &&
    thread.externalRequestId?.startsWith('claude:') === true
  );
}

// ── Sharing ──────────────────────────────────────────────────────

/**
 * Whether to ask the thread's runner to follow its checkout while it is open
 * (openspec `follow-open-checkout`). The owner's only: the route is not on the
 * steer allow-list. Not a sandbox thread's: nobody edits there with an editor,
 * and asking every 30 s would only wake or miss a stopped machine.
 */
export function canFollowCheckout(
  thread: (ThreadGitContextLike & Partial<Pick<Thread, 'userId'>>) | null | undefined,
  currentUserId: string | null | undefined,
): boolean {
  if (!thread || !currentUserId || thread.userId !== currentUserId) return false;
  return canLoadGitHistory(thread) && !runsInSandbox(thread);
}

/**
 * Whether the current user is viewing a thread that was SHARED with them
 * (i.e. they are not its owner). Read-only: a sharee may read + comment but
 * must never drive the agent, do git, fork/rewind, or change model/permission.
 * Gate every such affordance on this predicate instead of inlining an owner
 * check. `currentUserId` comes from the auth store at the call site.
 *
 * Mirrors the server's split: `requireThreadView` (owner OR sharee) for reads,
 * `requireThreadOwner` for everything else.
 */
export function isReadOnlyShare(
  thread: Pick<Thread, 'userId'> | null | undefined,
  currentUserId: string | null | undefined,
): boolean {
  if (!thread || !currentUserId) return false;
  return thread.userId !== currentUserId;
}

/**
 * Whether the current viewer may STEER this thread (send follow-ups). True for
 * the owner, OR a sharee whose grant level is `steer` (thread-sharing-steer).
 * `viewerShareLevel` is populated by the single-thread fetch (`GET /threads/:id`);
 * a `view` sharee — or a sharee on a list-only thread with no level loaded —
 * returns false. Mirrors the server's `requireThreadSteer` gate.
 */
export function canSteerShare(
  thread: Pick<Thread, 'userId' | 'viewerShareLevel'> | null | undefined,
  currentUserId: string | null | undefined,
): boolean {
  if (!thread || !currentUserId) return false;
  if (thread.userId === currentUserId) return true; // owner
  return thread.viewerShareLevel === 'steer';
}

/**
 * Whether the current viewer may POST a comment on this thread. Owner → yes; a
 * `comment` or `steer` sharee → yes; a `view` (read-only) sharee → no. Mirrors
 * the server's `comment` capability gate on `POST /:id/comments`. Use this to
 * gate the comment INPUT; reading comments is governed by `canShowComments`.
 */
export function canCommentShare(
  thread: Pick<Thread, 'userId' | 'viewerShareLevel'> | null | undefined,
  currentUserId: string | null | undefined,
): boolean {
  if (!thread || !currentUserId) return false;
  if (thread.userId === currentUserId) return true; // owner
  return thread.viewerShareLevel === 'comment' || thread.viewerShareLevel === 'steer';
}

/**
 * Whether the current viewer may READ git state (status/diff/log) for this
 * thread. Owner → yes; a `steer` sharee → yes (read-only); a `view` sharee → no.
 * Git WRITE (commit/push/PR) stays owner-only — gate those on ownership, never
 * on this predicate. Mirrors the server git-route split (reads → steer, writes →
 * owner). Kept separate from `canSteerShare` so the two can diverge later
 * without touching call sites, though today `steer` unlocks both.
 */
export function canViewGitShare(
  thread: Pick<Thread, 'userId' | 'viewerShareLevel'> | null | undefined,
  currentUserId: string | null | undefined,
): boolean {
  return canSteerShare(thread, currentUserId);
}

/**
 * Whether the Comments affordance (header icon + docked panel) should appear.
 * Comments are a thread-level discussion shared by the owner and every sharee,
 * so this is true for ANY real thread the user can view — owner OR sharee, with
 * or without git. The only exclusion is scratch threads, which are private,
 * projectless, and have no audience to comment with.
 */
export function canShowComments(thread: ThreadLike): boolean {
  if (!thread) return false;
  return !thread.isScratch;
}

// ── Thread recap ─────────────────────────────────────────────────

/**
 * Whether a recap of the thread's activity may be offered to the viewer
 * (openspec `thread-recap`): only to its owner, never to a sharee (the server
 * refuses them too), never for a sandbox thread, whose runner has no
 * credential for the user's utility model, and never for an automation's run,
 * which the owner did not leave halfway: its last message is its report.
 */
export function canShowRecap(
  thread:
    | (Pick<Thread, 'userId'> & {
        runtime?: string | null;
        source?: string;
        automationId?: string | null;
      })
    | null
    | undefined,
  currentUserId: string | null | undefined,
): boolean {
  if (!thread || !currentUserId) return false;
  return thread.userId === currentUserId && !runsInSandbox(thread) && !isAutomationThread(thread);
}

/**
 * How long the owner must have been away before a recap is offered, when the
 * profile does not say (`threadRecapMinAbsenceMinutes`).
 */
const DEFAULT_RECAP_MIN_ABSENCE_MS = 5 * 60_000;

function timeOf(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Whether the thread has activity the owner has not seen after an absence of
 * at least `minAbsenceMs` (the profile's `threadRecapMinAbsenceMinutes`). A
 * thread never read counts as read at its creation time. `now` is passed in so
 * the rule stays pure.
 */
export function shouldOfferRecap(
  readAt: string | null | undefined,
  newestActivityAt: string | null | undefined,
  now: number,
  createdAt: string | null | undefined,
  minAbsenceMs: number = DEFAULT_RECAP_MIN_ABSENCE_MS,
): boolean {
  const read = timeOf(readAt) ?? timeOf(createdAt);
  const newest = timeOf(newestActivityAt);
  if (read === null || newest === null) return false;
  return newest > read && now - read >= minAbsenceMs;
}

// ── Routing ──────────────────────────────────────────────────────

/**
 * App-internal route for a thread's detail view. Scratch threads live at
 * `/scratch/:id`; normal threads at `/projects/:projectId/threads/:id`.
 * Use this everywhere instead of hand-rolled string interpolation.
 */
export function getThreadRoute(thread: Pick<Thread, 'id' | 'projectId' | 'isScratch'>): string {
  if (thread.isScratch) return `/scratch/${thread.id}`;
  return `/projects/${thread.projectId}/threads/${thread.id}`;
}

// ── Sidebar visibility ───────────────────────────────────────────

type ThreadSidebarLike = Pick<Thread, 'archived' | 'status' | 'stage' | 'parentThreadId'>;

/**
 * True for a thread parked in the backlog: created with "send to backlog" (or
 * saved there when leaving the compose form) and never started. It lives on
 * the Kanban board until someone launches it. A fork is also created idle in
 * the backlog stage, but the user opens it right away, so it is not one.
 */
function isBacklogItem(thread: ThreadSidebarLike): boolean {
  return thread.status === 'idle' && thread.stage === 'backlog' && !thread.parentThreadId;
}

/** Whether a project thread is listed in the sidebar. */
export function showsInSidebar(thread: ThreadSidebarLike): boolean {
  return !thread.archived && !isBacklogItem(thread);
}

// ── Sidebar storage discriminator ────────────────────────────────

/**
 * Which Zustand bucket a thread is stored in. WS handlers use this to
 * decide whether to patch `threadsByProject[pid]` or `scratchThreads`.
 */
export type SidebarBucket = 'scratch' | 'project';

export function getSidebarBucket(thread: ThreadLike): SidebarBucket {
  return thread?.isScratch ? 'scratch' : 'project';
}
