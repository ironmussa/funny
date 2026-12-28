/**
 * Which folder a Git fact is about (openspec `git-repository-per-checkout`,
 * D3). A checkout is a folder with a working tree; everything funny shows about
 * its uncommitted changes is kept once, under this key, whoever asks: a local
 * thread, its project with no thread open, or the History graph.
 *
 * A folder's path is not known on every client and repeats across machines, so
 * the key names its owner first. Browser-safe: no Node imports.
 */

/** A thread's place, with the variants the caller's own predicates decided. */
export interface ThreadPlace {
  id: string;
  projectId: string;
  mode?: string | null;
  worktreePath?: string | null;
  /** Its checkout is a clone in its own sandbox. */
  sandbox: boolean;
  /** It has no Git at all. */
  scratch: boolean;
  /** It belongs to another user, whose folders are not the viewer's. */
  shared: boolean;
}

/** One spelling of a folder: forward slashes, none repeated, none at the end. */
export function normalizeCheckoutPath(path: string): string {
  const slashed = path.replace(/\\/g, '/').replace(/(?!^)\/{2,}/g, '/');
  return slashed.length > 1 ? slashed.replace(/\/$/, '') : slashed;
}

/**
 * Whose folders a thread's repository has: its sandbox's, another user's, or
 * those of the project on the viewer's own machine.
 */
export function checkoutScope(thread: ThreadPlace): string {
  if (thread.sandbox) return `sandbox:${thread.id}`;
  if (thread.shared) return `shared:${thread.id}`;
  return thread.projectId;
}

/** The project's own folder. */
export function rootCheckoutKey(scope: string): string {
  return `${scope}:root`;
}

/** A linked worktree of the repository. */
export function worktreeCheckoutKey(scope: string, path: string): string {
  return `${scope}:${normalizeCheckoutPath(path)}`;
}

/**
 * The checkout a thread works in; `null` when it has none: a scratch thread, or
 * a worktree thread whose worktree is not created yet or was removed. Never the
 * project's folder in its place.
 */
export function checkoutKey(thread: ThreadPlace): string | null {
  if (thread.scratch || !thread.projectId) return null;
  const scope = checkoutScope(thread);
  // One thread, one folder: where it is on that machine does not matter.
  if (thread.sandbox || thread.shared) return scope;
  if (thread.worktreePath) return worktreeCheckoutKey(scope, thread.worktreePath);
  return thread.mode === 'worktree' ? null : rootCheckoutKey(scope);
}
