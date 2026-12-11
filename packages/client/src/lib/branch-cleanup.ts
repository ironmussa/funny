/**
 * Which branches at a commit the graph's ⋮ menu offers to clean up: the
 * worktree a branch is checked out in, the local branch, the branch on origin.
 * Pure, so the rule is tested apart from the menu.
 */
import { type FoldedRef, type GraphBranchSummary, isStashRef } from '@/lib/graph-refs';

/** The funny thread whose worktree a branch is checked out in. */
export interface WorktreeThread {
  id: string;
  title: string;
  /** Archiving a running thread keeps its worktree (server rule): not offered then. */
  active: boolean;
}

/** What the graph knows about the project's checkouts, built once per graph. */
export interface BranchCleanupContext {
  projectId: string;
  /** The repository's default branch; nothing is offered while it is unknown. */
  defaultBranch: string | null;
  /** The branch of the project's main checkout. */
  mainCheckoutBranch: string | null;
  /** Branch → path of the linked worktree it is checked out in. */
  worktreePathByBranch: ReadonlyMap<string, string>;
  /** Worktree path → the (unarchived) funny thread working there. */
  threadByWorktreePath: ReadonlyMap<string, WorktreeThread>;
}

export interface WorktreeCleanupTarget {
  branch: string;
  worktreePath: string;
  /** Set when the worktree is a funny thread's: it is archived, not removed by hand. */
  thread?: WorktreeThread;
}

export interface BranchCleanupTargets {
  projectId: string;
  /** Every local branch at the commit checked out in a linked worktree (to copy its path). */
  worktrees: WorktreeCleanupTarget[];
  /** Linked worktrees to remove, without a thread. */
  removeWorktree: WorktreeCleanupTarget[];
  /** Threads to archive, which removes their worktree. */
  archiveThread: WorktreeCleanupTarget[];
  /** Local branches checked out nowhere. */
  deleteLocal: string[];
  /** Branches origin has. */
  deleteRemote: string[];
}

const NONE: BranchCleanupTargets = {
  projectId: '',
  worktrees: [],
  removeWorktree: [],
  archiveThread: [],
  deleteLocal: [],
  deleteRemote: [],
};

export function hasCleanupTargets(targets: BranchCleanupTargets | undefined): boolean {
  if (!targets) return false;
  return (
    targets.removeWorktree.length +
      targets.archiveThread.length +
      targets.deleteLocal.length +
      targets.deleteRemote.length >
    0
  );
}

/** The local branches at a commit checked out in a linked worktree, with their paths. */
function linkedWorktreesAt(
  refs: readonly FoldedRef[],
  context: BranchCleanupContext,
): WorktreeCleanupTarget[] {
  return refs.flatMap((ref) => {
    const worktreePath = ref.kind === 'local' ? context.worktreePathByBranch.get(ref.name) : null;
    return worktreePath ? [{ branch: ref.name, worktreePath }] : [];
  });
}

/**
 * A local branch the menu may clean up: never the default branch, the main
 * checkout's branch or the graph's current branch, the stash or a detached HEAD.
 */
function isCleanableBranch(
  ref: FoldedRef,
  summary: GraphBranchSummary | undefined,
  context: BranchCleanupContext,
): boolean {
  if (ref.kind !== 'local' || ref.name === 'HEAD' || isStashRef(ref.name)) return false;
  if (ref.isCurrent || summary?.isCurrent) return false;
  return ref.name !== context.defaultBranch && ref.name !== context.mainCheckoutBranch;
}

/** Adds what the menu offers for one cleanable branch. */
function addBranchTargets(
  targets: BranchCleanupTargets,
  ref: FoldedRef,
  summary: GraphBranchSummary | undefined,
  context: BranchCleanupContext,
): void {
  const branch = ref.name;
  const worktreePath = context.worktreePathByBranch.get(branch);
  const thread = worktreePath ? context.threadByWorktreePath.get(worktreePath) : undefined;
  if (!worktreePath) targets.deleteLocal.push(branch);
  else if (!thread) targets.removeWorktree.push({ branch, worktreePath });
  // Archiving a running thread keeps its worktree: nothing to offer then.
  else if (!thread.active) targets.archiveThread.push({ branch, worktreePath, thread });
  if (ref.syncedRemote || summary?.remoteRef) targets.deleteRemote.push(branch);
}

/**
 * The clean-up actions for the local branches at a commit (see
 * {@link isCleanableBranch}); never a remote-only ref (its chip is not a
 * branch of this checkout). Nothing while the default branch is unknown.
 */
export function branchCleanupTargets(
  refs: readonly FoldedRef[],
  summaries: ReadonlyMap<string, GraphBranchSummary>,
  context: BranchCleanupContext | null,
): BranchCleanupTargets {
  if (!context) return NONE;
  const worktrees = linkedWorktreesAt(refs, context);
  if (!context.defaultBranch) return { ...NONE, worktrees };
  const targets: BranchCleanupTargets = {
    projectId: context.projectId,
    worktrees,
    removeWorktree: [],
    archiveThread: [],
    deleteLocal: [],
    deleteRemote: [],
  };
  for (const ref of refs) {
    const summary = summaries.get(ref.name);
    if (isCleanableBranch(ref, summary, context)) addBranchTargets(targets, ref, summary, context);
  }
  return targets;
}
