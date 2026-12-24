/**
 * The worktree state of a worktree thread (openspec `missing-worktree-state`):
 * whether its checkout exists and, when it does not, what happened to its
 * work and what the user can do. The runner reads the facts from the
 * repository; this module decides the state and the actions it offers, for
 * the runner and the client alike. Browser-safe: no Node imports.
 */

export const WORKTREE_STATES = ['present', 'restorable', 'integrated', 'lost', 'unknown'] as const;

export type WorktreeStateKind = (typeof WORKTREE_STATES)[number];

/** What the runner read from the repository (see `readThreadWorktreeFacts` in `@funny/core/git`). */
export interface WorktreeStateFacts {
  checkoutExists: boolean;
  localBranchExists: boolean;
  remoteBranchExists: boolean;
  headCommit: string | null;
  commitExists: boolean;
  inBase: boolean;
}

/** A worktree thread's state, as the runner answers it. */
export interface WorktreeState {
  state: WorktreeStateKind;
  worktreePath: string | null;
  branch: string | null;
  baseBranch: string | null;
  /** The branch's last known commit (`integrated`, `lost`). */
  headCommit: string | null;
  /** `lost` only: the commit is still in the repository and Recover commits can bring it back. */
  recoverable: boolean;
  /** `restorable` only: the branch is only on `origin`; a restore creates it locally. */
  remoteOnly: boolean;
}

/** The actions the notice offers, in order; the first is the primary one. */
export type WorktreeAction = 'restore' | 'recover' | 'continue' | 'archive';

/** The decided part of a {@link WorktreeState}. */
export type WorktreeStateDecision = Pick<WorktreeState, 'state' | 'recoverable' | 'remoteOnly'>;

/** The state the facts mean (the table of design D1). */
export function decideWorktreeState(facts: WorktreeStateFacts): WorktreeStateDecision {
  if (facts.checkoutExists) return { state: 'present', recoverable: false, remoteOnly: false };
  if (facts.localBranchExists || facts.remoteBranchExists) {
    return { state: 'restorable', recoverable: false, remoteOnly: !facts.localBranchExists };
  }
  if (!facts.headCommit) return { state: 'unknown', recoverable: false, remoteOnly: false };
  if (facts.commitExists && facts.inBase) {
    return { state: 'integrated', recoverable: false, remoteOnly: false };
  }
  return { state: 'lost', recoverable: facts.commitExists, remoteOnly: false };
}

/** The actions a state offers (spec: "The composer is replaced by a notice"). */
export function worktreeActions(
  state: Pick<WorktreeState, 'state' | 'recoverable'>,
): WorktreeAction[] {
  switch (state.state) {
    case 'present':
      return [];
    case 'restorable':
      return ['restore', 'archive'];
    case 'integrated':
      return ['archive', 'continue'];
    case 'lost':
      return state.recoverable ? ['recover', 'continue', 'archive'] : ['continue', 'archive'];
    case 'unknown':
      return ['continue', 'archive'];
  }
}

/** Whether the action may run from the state (the runner refuses it otherwise). */
export function allowsWorktreeAction(
  state: Pick<WorktreeState, 'state' | 'recoverable'>,
  action: WorktreeAction,
): boolean {
  return worktreeActions(state).includes(action);
}

/**
 * Statuses in which a worktree thread has no path yet: its worktree is being
 * created, or waits for the thread's first start (`idle`, a backlog thread).
 */
const WORKTREE_TO_COME: ReadonlySet<string> = new Set(['idle', 'setting_up', 'pending']);

/**
 * Whether a worktree thread names no worktree although its setup is behind it:
 * funny removed the worktree (a cleanup, a move to Done, an archive) and
 * cleared the path, or its creation failed. Read from the thread's row alone,
 * so the runner and the client agree. A sandbox thread's checkout is in its
 * sandbox and is never recorded. A row without a status says nothing.
 */
export function isWorktreeRemoved(
  thread:
    | {
        mode?: string | null;
        worktreePath?: string | null;
        runtime?: string | null;
        status?: string | null;
      }
    | null
    | undefined,
): boolean {
  if (thread?.mode !== 'worktree' || thread.worktreePath || thread.runtime === 'sandbox') {
    return false;
  }
  return !!thread.status && !WORKTREE_TO_COME.has(thread.status);
}

/** The refusal of a git request or a follow-up for a thread whose checkout is missing. */
export function worktreeMissingMessage(worktreePath: string | null | undefined): string {
  return worktreePath
    ? `This thread's worktree no longer exists at ${worktreePath}.`
    : "This thread's worktree no longer exists.";
}

/**
 * Whether a thread found `integrated` moves to `done` now (spec: "An
 * integrated thread moves to done once"): never an archived thread or one in
 * `done`, and never one that was in `done` before, so a thread the user moved
 * out of `done` stays where they put it.
 */
export function shouldSettleIntegrated(
  thread: { stage: string; archived?: boolean | null },
  enteredDoneBefore: boolean,
): boolean {
  if (thread.archived || thread.stage === 'archived') return false;
  return thread.stage !== 'done' && !enteredDoneBefore;
}
