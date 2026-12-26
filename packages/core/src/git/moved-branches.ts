/** What moved between two reads of `getGraphRefsFingerprint`. */

import { basename } from 'path';

/** What a thread's status can depend on, among what moved. */
export interface MovedBranches {
  /** Local branches created, moved or deleted, sorted. */
  branches: string[];
  /**
   * Folder names of the linked worktrees whose checked-out branch moved or is
   * another one, sorted: a thread's worktree may have left the thread's branch.
   */
  worktrees: string[];
}

interface GraphRefs {
  /** The checked-out branch, or the commit of a detached HEAD. */
  head: string;
  /** Short branch name → commit. */
  branches: Map<string, string>;
  /** Path of a linked worktree → its branch and commit. */
  worktrees: Map<string, string>;
  /** Every tag (full name) → object. */
  tags: Map<string, string>;
  /** The lines of the remote-tracking refs and the stash. */
  shared: string;
}

const BRANCH = 'refs/heads/';
const REF_LINE = /^([* ]?)(refs\/\S+) (\S+) ?(.*)$/;

function parseGraphRefs(fingerprint: string): GraphRefs {
  const [commit, ...lines] = fingerprint.split('\n');
  const refs: GraphRefs = {
    head: commit,
    branches: new Map(),
    worktrees: new Map(),
    tags: new Map(),
    shared: '',
  };
  for (const line of lines) {
    const [, checkedOut, name, tip, worktree] = REF_LINE.exec(line) ?? [];
    if (!name) continue;
    if (checkedOut === '*') refs.head = name;
    else if (worktree) refs.worktrees.set(worktree, `${name} ${tip}`);
    if (name.startsWith(BRANCH)) refs.branches.set(name.slice(BRANCH.length), tip);
    else if (name.startsWith('refs/tags/')) refs.tags.set(name, tip);
    else refs.shared += `${name} ${tip}\n`;
  }
  return refs;
}

/** The keys whose value is not the same in both maps. */
function changedKeys(old: Map<string, string>, now: Map<string, string>): string[] {
  const keys = new Set([...old.keys(), ...now.keys()]);
  return [...keys].filter((key) => old.get(key) !== now.get(key)).sort();
}

/**
 * The branches (and the worktrees on them) that differ between two fingerprints
 * of one repository. Undefined when that does not tell which threads are
 * affected: there is no earlier fingerprint, a remote-tracking ref moved (the
 * unpushed count leaves out the commits of all of them), the stash moved (some
 * checkout's files changed with it, and git does not say which), a tag was
 * moved or deleted (a thread may be based on it), or the checkout changed branch.
 */
export function movedBranches(
  before: string | undefined,
  after: string,
): MovedBranches | undefined {
  if (before === undefined) return undefined;
  const old = parseGraphRefs(before);
  const now = parseGraphRefs(after);
  if (old.head !== now.head || old.shared !== now.shared) return undefined;
  for (const [tag, tip] of old.tags) if (now.tags.get(tag) !== tip) return undefined;
  const folders = changedKeys(old.worktrees, now.worktrees).map((path) => basename(path));
  return {
    branches: changedKeys(old.branches, now.branches),
    worktrees: [...new Set(folders)].sort(),
  };
}
