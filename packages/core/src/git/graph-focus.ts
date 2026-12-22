/**
 * The "focus on one branch" view of the commit graph: which revisions `git log`
 * walks so the graph shows one branch as the trunk, the branches merged into
 * it, and optionally the branches still on their way to it.
 */

import { badRequest, processError, type DomainError } from '@funny/shared/errors';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { isAncestor as reachableFrom } from './ancestry.js';
import { gitOptional } from './base.js';
import { gitRead } from './process.js';
import { isSafeGitRefArg } from './ref-guard.js';

/** What the caller asks to focus on. */
export interface GraphFocusRequest {
  /** Branch name as shown in the graph: `lane/x` or `origin/lane/x`. */
  branch: string;
  /**
   * Branch whose history is left out (only what `branch` adds on top of it is
   * shown). Defaults to none; the route passes the repository's default branch.
   */
  base?: string | null;
  /** Also walk the branches that forked from `branch` and are not merged into it yet. */
  includePending?: boolean;
}

/** The resolved focus: the revisions `git log` walks and the commit pinned to lane 0. */
export interface GraphFocus {
  /** Commit the focused branch points at; its first-parent line is the trunk. */
  tip: string;
  /** Full ref name of the focused branch (the one `tip` comes from). */
  ref: string;
  /** Full ref name of the base whose history is hidden, or null when none is. */
  baseRef: string | null;
  /** Positional revisions for `git log`, base exclusion included (`^<hash>`). */
  revisions: string[];
  /** Pending branches walked with the focused one (full ref names). */
  pendingRefs: string[];
}

/** First-parent commits of the focused branch checked for forks. */
const PENDING_SCAN_COMMITS = 300;
/** At most this many pending branches are walked. */
const MAX_PENDING_REFS = 100;

const BRANCH_NAME = /^[\w./@+-]+$/;

/** A branch name the caller may name: no option, no range, no revision syntax. */
export function isFocusBranchName(name: string): boolean {
  return (
    isSafeGitRefArg(name) &&
    BRANCH_NAME.test(name) &&
    !name.includes('..') &&
    !name.includes('@{') &&
    !name.endsWith('/') &&
    !name.endsWith('.lock')
  );
}

/** The commit a full ref points at, or null when it does not exist. */
function commitOf(cwd: string, fullRef: string): Promise<string | null> {
  return gitOptional(['rev-parse', '--verify', '--quiet', `${fullRef}^{commit}`], cwd);
}

/** True when `ancestor` is reachable from `descendant`; false when git cannot tell. */
async function isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  return (await reachableFrom(cwd, ancestor, descendant)).unwrapOr(false);
}

interface ResolvedBranch {
  ref: string;
  tip: string;
  /** Every existing ref of the branch (local and its remote copy), to walk them all. */
  refs: string[];
}

/**
 * Resolve a branch name to its refs. `origin/x` names the remote ref only; `x`
 * names the local branch and its `origin/x` copy, and the tip is the one ahead
 * (the remote when the local branch is behind it, the local one otherwise).
 */
async function resolveBranch(cwd: string, name: string): Promise<ResolvedBranch | null> {
  const local = `refs/heads/${name}`;
  const remoteCopy = `refs/remotes/origin/${name}`;
  const asRemote = `refs/remotes/${name}`;
  const [localTip, remoteTip, asRemoteTip] = await Promise.all([
    commitOf(cwd, local),
    commitOf(cwd, remoteCopy),
    commitOf(cwd, asRemote),
  ]);
  if (localTip) {
    if (remoteTip && remoteTip !== localTip && (await isAncestor(cwd, localTip, remoteTip))) {
      return { ref: remoteCopy, tip: remoteTip, refs: [local, remoteCopy] };
    }
    return { ref: local, tip: localTip, refs: remoteTip ? [local, remoteCopy] : [local] };
  }
  if (remoteTip) return { ref: remoteCopy, tip: remoteTip, refs: [remoteCopy] };
  if (asRemoteTip) return { ref: asRemote, tip: asRemoteTip, refs: [asRemote] };
  return null;
}

/**
 * The base whose history is hidden, or null when hiding it would hide the whole
 * branch (the branch IS the base, or it is already merged into it).
 */
async function resolveBase(
  cwd: string,
  base: string | null | undefined,
  focus: ResolvedBranch,
): Promise<ResolvedBranch | null> {
  if (!base || !isFocusBranchName(base)) return null;
  const resolved = await resolveBranch(cwd, base);
  if (!resolved || focus.refs.includes(resolved.ref)) return null;
  if (await isAncestor(cwd, focus.tip, resolved.tip)) return null;
  return resolved;
}

/**
 * Branches (local and remote) that contain a commit of the focused branch's
 * first-parent line but are not merged into it: the ones forked from it, or
 * that merged it in, and have not come back yet.
 */
async function pendingBranchRefs(
  cwd: string,
  focus: ResolvedBranch,
  base: ResolvedBranch | null,
): Promise<string[]> {
  const scan = await gitRead(
    [
      'rev-list',
      '--first-parent',
      '-n',
      String(PENDING_SCAN_COMMITS),
      focus.tip,
      ...(base ? [`^${base.tip}`] : []),
    ],
    { cwd, reject: false },
  );
  const commits = scan.exitCode === 0 ? scan.stdout.split('\n').filter(Boolean) : [];
  if (commits.length === 0) return [];
  const listed = await gitRead(
    [
      'for-each-ref',
      '--format=%(refname)',
      `--no-merged=${focus.tip}`,
      ...commits.map((hash) => `--contains=${hash}`),
      'refs/heads',
      'refs/remotes',
    ],
    { cwd, reject: false },
  );
  if (listed.exitCode !== 0) return [];
  const own = new Set([...focus.refs, ...(base?.refs ?? [])]);
  return listed.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((ref) => ref && !ref.endsWith('/HEAD') && !own.has(ref))
    .slice(0, MAX_PENDING_REFS);
}

/**
 * Resolve what the graph walks to focus on one branch. Fails with BAD_REQUEST
 * for a name that is not a plain branch name, and when no such branch exists.
 */
export function resolveGraphFocus(
  cwd: string,
  request: GraphFocusRequest,
): ResultAsync<GraphFocus, DomainError> {
  if (!isFocusBranchName(request.branch)) {
    return errAsync(badRequest(`Invalid branch name: ${request.branch}`));
  }
  return ResultAsync.fromPromise(
    (async () => {
      const focus = await resolveBranch(cwd, request.branch);
      if (!focus) return null;
      const base = await resolveBase(cwd, request.base, focus);
      const pendingRefs = request.includePending ? await pendingBranchRefs(cwd, focus, base) : [];
      return {
        tip: focus.tip,
        ref: focus.ref,
        baseRef: base?.ref ?? null,
        revisions: [...focus.refs, ...pendingRefs, ...(base ? [`^${base.tip}`] : [])],
        pendingRefs,
      };
    })(),
    (error) => processError(String(error), 1, ''),
  ).andThen((focus) =>
    focus ? okAsync(focus) : errAsync(badRequest(`Unknown branch: ${request.branch}`)),
  );
}
