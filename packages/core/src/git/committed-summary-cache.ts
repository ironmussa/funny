/**
 * The committed summary of each (base, branch) pair, kept while every commit it
 * was counted from stays where it was. The bulk git status asks for all the
 * listed branches each time any ref of the project moves, and most of them did
 * not. The refs are read at most twice per request, never once per branch.
 */

import { createHash } from 'crypto';
import { stat } from 'fs/promises';

import { internal, type DomainError } from '@funny/shared/errors';
import { ok, ResultAsync, type Result } from 'neverthrow';

import { gitRead } from './process.js';
import { GRAPH_REFS } from './ref-fingerprint.js';
import type { GitStatusSummary } from './status.js';

export interface BranchPair {
  baseBranch: string;
  branch: string;
}

interface KeptSummary {
  key: string;
  summary: GitStatusSummary;
}

/** Repositories remembered, and pairs of each; the one kept longest goes first. */
const MAX_REPOSITORIES = 100;
const MAX_PAIRS_PER_REPOSITORY = 2_000;

/** By repository path, then by pair: only the last summary of a pair is kept. */
const repositories = new Map<string, Map<string, KeptSummary>>();

/**
 * By repository, pair and commits, until the request that started it has kept
 * the answer: two requests at once compute a pair once.
 */
const running = new Map<string, PromiseLike<Result<GitStatusSummary, DomainError>>>();

function setBounded<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size <= limit) return;
  for (const oldest of map.keys()) {
    map.delete(oldest);
    return;
  }
}

function keptSummariesOf(repoCwd: string): Map<string, KeptSummary> {
  const kept = repositories.get(repoCwd) ?? new Map<string, KeptSummary>();
  setBounded(repositories, repoCwd, kept, MAX_REPOSITORIES);
  return kept;
}

/** Where every branch, remote-tracking branch and tag of a repository is. */
interface RefTips {
  /** Full ref name → object id. */
  tips: Map<string, string>;
  /** Local branch (full name) → the full name of its configured upstream. */
  upstreams: Map<string, string>;
  /** Digest of the commits on any remote, which the unpushed count leaves out. */
  remoteTips: string;
  /** Changes when a shallow clone gets more history without a ref moving. */
  shallow: string;
}

function readRefTips(repoCwd: string): ResultAsync<RefTips, DomainError> {
  const read = Promise.all([
    gitRead(['for-each-ref', '--format=%(refname) %(objectname) %(upstream)', ...GRAPH_REFS], {
      cwd: repoCwd,
    }),
    gitRead(['rev-parse', '--path-format=absolute', '--git-path', 'shallow'], {
      cwd: repoCwd,
    }).then(({ stdout }) => stat(stdout.trim()).catch(() => null)),
  ]);
  return ResultAsync.fromPromise(read, (error) => internal(String(error))).map(
    ([refs, shallow]) => {
      const tips = new Map<string, string>();
      const upstreams = new Map<string, string>();
      const remote = new Set<string>();
      for (const line of refs.stdout.split('\n')) {
        const [name, tip, upstream] = line.split(' ');
        if (!name || !tip) continue;
        tips.set(name, tip);
        if (upstream) upstreams.set(name, upstream);
        if (name.startsWith('refs/remotes/')) remote.add(tip);
      }
      return {
        tips,
        upstreams,
        // Part of every pushed pair's key: the list itself would be kept once per pair.
        remoteTips: createHash('sha1')
          .update([...remote].sort().join())
          .digest('hex'),
        shallow: shallow ? `${shallow.mtimeMs}:${shallow.size}` : '',
      };
    },
  );
}

/** The ref git reads for a short name, in git's own order (gitrevisions), with its commit. */
function resolveRef({ tips }: RefTips, name: string): string | undefined {
  // `HEAD` and the like are not among the refs read; a full id is itself.
  if (/^[A-Z_]*HEAD$/.test(name) || /^[0-9a-f]{40,64}$/.test(name)) return undefined;
  const ref = [
    name,
    `refs/${name}`,
    `refs/tags/${name}`,
    `refs/heads/${name}`,
    `refs/remotes/${name}`,
    `refs/remotes/${name}/HEAD`,
  ].find((candidate) => tips.has(candidate));
  return ref && `${ref}=${tips.get(ref)}`;
}

/**
 * Everything the summary of a pair is counted from. Undefined when a name is
 * not a ref that was read (a deleted branch, a bare commit): such a summary is
 * computed every time.
 */
function summaryKey(refs: RefTips, { baseBranch, branch }: BranchPair): string | undefined {
  const base = resolveRef(refs, baseBranch);
  const tip = resolveRef(refs, branch);
  if (!base || !tip) return undefined;
  // The native module compares with origin's branch of the same name, the CLI
  // with the configured upstream. Only a branch with one of them is counted
  // against the remotes, so another branch's push leaves the rest alone.
  const upstream = refs.upstreams.get(`refs/heads/${branch}`);
  const remotes = [`refs/remotes/origin/${branch}`, upstream].map(
    (ref) => ref && refs.tips.get(ref) && `${ref}=${refs.tips.get(ref)}`,
  );
  const excluded = remotes.some(Boolean) ? refs.remoteTips : '';
  return [base, tip, ...remotes, excluded, refs.shallow].join('\n');
}

/**
 * The committed summaries of `pairs`, in their order: the kept one while the
 * commits it depends on have not moved, else what `compute` answers. `compute`
 * calls `onPartial` when a part of its answer could not be read; neither that
 * answer nor a failure is kept. When the refs cannot be read nothing is reused
 * or kept, and `onRefsUnread` gets the reason.
 */
export async function reuseCommittedSummaries<Pair extends BranchPair>(
  repoCwd: string,
  pairs: readonly Pair[],
  compute: (
    pair: Pair,
    onPartial: () => void,
  ) => PromiseLike<Result<GitStatusSummary, DomainError>>,
  onRefsUnread?: (error: DomainError) => void,
): Promise<Array<Result<GitStatusSummary, DomainError>>> {
  if (pairs.length === 0) return [];
  const kept = keptSummariesOf(repoCwd);
  const before = await readRefTips(repoCwd);
  if (before.isErr()) onRefsUnread?.(before.error);
  const refs = before.unwrapOr(undefined);
  const computed: Computed[] = [];
  /** What this request computes, for the others to join until it is kept. */
  const own: string[] = [];

  const summaryOf = async (pair: Pair) => {
    const key = refs && summaryKey(refs, pair);
    if (key === undefined) return compute(pair, () => {});
    const known = kept.get(pairName(pair));
    if (known?.key === key) return ok(known.summary);
    const id = [repoCwd, pairName(pair), key].join('\n');
    const joined = running.get(id);
    if (joined) return joined;
    let partial = false;
    const started = compute(pair, () => {
      partial = true;
    });
    running.set(id, started);
    own.push(id);
    const result = await started;
    if (!partial && result.isOk()) computed.push({ key, summary: result.value, pair });
    return result;
  };

  try {
    const summaries = await Promise.all(pairs.map(summaryOf));
    if (computed.length > 0) await keep(repoCwd, kept, computed, onRefsUnread);
    return summaries;
  } finally {
    for (const id of own) running.delete(id);
  }
}

interface Computed extends KeptSummary {
  pair: BranchPair;
}

async function keep(
  repoCwd: string,
  kept: Map<string, KeptSummary>,
  computed: Computed[],
  onRefsUnread?: (error: DomainError) => void,
): Promise<void> {
  // A ref that moved meanwhile may already be in the summary: under the old
  // commits' key it would come back if the ref ever did (an undone commit).
  const after = await readRefTips(repoCwd);
  if (after.isErr()) {
    onRefsUnread?.(after.error);
    return;
  }
  for (const { pair, key, summary } of computed) {
    if (summaryKey(after.value, pair) !== key) continue;
    setBounded(kept, pairName(pair), { key, summary }, MAX_PAIRS_PER_REPOSITORY);
  }
}

/** No ref name has a space. */
const pairName = ({ baseBranch, branch }: BranchPair) => `${baseBranch} ${branch}`;
