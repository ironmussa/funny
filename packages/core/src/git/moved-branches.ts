/** Which local branches differ between two reads of `getGraphRefsFingerprint`. */

interface GraphRefs {
  /** The checked-out branch, or the commit of a detached HEAD. */
  head: string;
  /** Short branch name → commit. */
  branches: Map<string, string>;
  /** Every tag (full name) → object. */
  tags: Map<string, string>;
  /** The lines of the remote-tracking refs. */
  remotes: string;
}

const BRANCH = 'refs/heads/';
const REF_LINE = /^([* ]?)(refs\/\S+) (\S+)$/;

function parseGraphRefs(fingerprint: string): GraphRefs {
  const [commit, ...lines] = fingerprint.split('\n');
  const refs: GraphRefs = { head: commit, branches: new Map(), tags: new Map(), remotes: '' };
  for (const line of lines) {
    const [, checkedOut, name, tip] = REF_LINE.exec(line) ?? [];
    if (!name) continue;
    if (checkedOut === '*') refs.head = name;
    if (name.startsWith(BRANCH)) refs.branches.set(name.slice(BRANCH.length), tip);
    else if (name.startsWith('refs/tags/')) refs.tags.set(name, tip);
    else if (name.startsWith('refs/remotes/')) refs.remotes += `${line}\n`;
  }
  return refs;
}

/**
 * The local branches created, moved or deleted between two fingerprints of one
 * repository, sorted. Undefined when their names do not tell which threads are
 * affected: there is no earlier fingerprint, a remote-tracking ref moved (the
 * unpushed count leaves out the commits of all of them), a tag was moved or
 * deleted (a thread may be based on it), or the checkout changed branch.
 */
export function movedBranches(before: string | undefined, after: string): string[] | undefined {
  if (before === undefined) return undefined;
  const old = parseGraphRefs(before);
  const now = parseGraphRefs(after);
  if (old.head !== now.head || old.remotes !== now.remotes) return undefined;
  for (const [tag, tip] of old.tags) if (now.tags.get(tag) !== tip) return undefined;
  const names = new Set([...old.branches.keys(), ...now.branches.keys()]);
  return [...names].filter((name) => old.branches.get(name) !== now.branches.get(name)).sort();
}
