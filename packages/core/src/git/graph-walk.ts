/**
 * Which commits the commit graph walks: the trailing `git log` arguments and
 * the native module's options for the same walk (HEAD, every ref, a ref
 * selection, or a focus's revisions).
 */

import type { NativeGraphLogOptions } from './native.js';

/** A full branch / remote ref name, safe to pass as an `--exclude` pattern. */
function isFullRefName(ref: string): boolean {
  return /^refs\/(heads|remotes)\/[\w./-]+$/.test(ref) && !ref.includes('..');
}

/**
 * With `all`, which refs the graph walks: the local branches (and tags and
 * HEAD), the remote-tracking branches of every remote or of the named ones.
 * Absent: every ref (`--all`).
 */
export interface GraphRefSelection {
  local: boolean;
  remotes: 'all' | readonly string[];
}

/** A remote name git accepts and a `--remotes=<name>` pattern cannot widen. */
export function isSafeRemoteName(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name) && !name.startsWith('-') && !name.startsWith('.');
}

/** Which commits the graph walks: HEAD, every ref, or a focus's revisions. */
export interface GraphWalk {
  all?: boolean;
  /** With `all`: full ref names left out of the traversal. */
  excludeRefs?: readonly string[];
  /** With `all`: the refs to walk instead of every ref. */
  refs?: GraphRefSelection;
  /** Revisions to walk instead of HEAD or `--all`. Overrides `all`. */
  revisions?: readonly string[];
}

/**
 * The trailing `git log` arguments of a graph walk. Checkpoint refs are excluded
 * before traversal so they neither create graph lanes nor consume pagination
 * slots; commits reachable from normal branches remain. `refs/funny/*` holds
 * funny's own snapshots (rewind checkpoints, undo snapshots): parentless commits
 * that would show up as unconnected nodes.
 */
export function graphWalkArgs({
  all = false,
  excludeRefs = [],
  revisions = [],
  refs,
}: GraphWalk): string[] {
  if (revisions.length > 0) return [...revisions, '--'];
  if (!all) return [];
  const excludes = excludeRefs.filter(isFullRefName).map((ref) => `--exclude=${ref}`);
  if (!refs || (refs.local && refs.remotes === 'all')) {
    return [...INTERNAL_REF_EXCLUDES.map((ref) => `--exclude=${ref}`), ...excludes, '--all'];
  }
  return selectedRefArgs(refs, excludes);
}

/**
 * The walk of a ref selection. git clears `--exclude` after each ref option,
 * so the exclusions are repeated before every one. Nothing selected walks HEAD.
 */
function selectedRefArgs(refs: GraphRefSelection, excludes: readonly string[]): string[] {
  const args: string[] = [];
  if (refs.local) args.push(...excludes, '--branches', ...excludes, '--tags', 'HEAD');
  if (refs.remotes === 'all') {
    args.push(...excludes, '--remotes');
  } else {
    for (const name of refs.remotes.filter(isSafeRemoteName)) {
      args.push(...excludes, `--remotes=${name}`);
    }
  }
  return args.length > 0 ? args : ['HEAD'];
}

/** The refs funny keeps for itself, left out of `--all` (see {@link graphWalkArgs}). */
const INTERNAL_REF_EXCLUDES = ['refs/t3/*', 'refs/funny/*'];

/** The native module's form of {@link graphWalkArgs}: the same commits. */
export function nativeGraphWalk({
  all = false,
  excludeRefs = [],
  revisions = [],
  refs,
}: GraphWalk): Omit<NativeGraphLogOptions, 'limit' | 'skip'> {
  const walk: Omit<NativeGraphLogOptions, 'limit' | 'skip'> = {
    revisions: [],
    refPrefixes: [],
    excludeRefs: excludeRefs.filter(isFullRefName),
    includeHead: false,
    worktreeHeads: false,
  };
  if (revisions.length > 0) return { ...walk, revisions: [...revisions] };
  if (!all) return { ...walk, includeHead: true };
  if (!refs || (refs.local && refs.remotes === 'all')) {
    return {
      ...walk,
      refPrefixes: ['refs/'],
      excludeRefs: [...INTERNAL_REF_EXCLUDES, ...walk.excludeRefs],
      includeHead: true,
      worktreeHeads: true,
    };
  }
  if (refs.local) walk.refPrefixes.push('refs/heads/', 'refs/tags/');
  if (refs.remotes === 'all') walk.refPrefixes.push('refs/remotes/');
  else {
    for (const name of refs.remotes.filter(isSafeRemoteName)) {
      walk.refPrefixes.push(`refs/remotes/${name}/`);
    }
  }
  // Nothing selected walks HEAD, like `selectedRefArgs`.
  return { ...walk, includeHead: refs.local || walk.refPrefixes.length === 0 };
}
