/**
 * Commit log and commit detail operations.
 */

import { dirname, relative } from 'node:path';

import { badRequest, processError, type DomainError } from '@funny/shared/errors';
import { errAsync, ResultAsync } from 'neverthrow';

import { checkoutHeads, rebasedHeads } from './checkout-heads.js';
import {
  graphWalkArgs,
  isSafeRemoteName,
  nativeGraphWalk,
  type GraphRefSelection,
  type GraphWalk,
} from './graph-walk.js';
import { getNativeGit } from './native.js';
import { gitRead, LARGE_OUTPUT_BYTES } from './process.js';
import { enrichRebaseEventsWithCommitPairs } from './rebase-commit-pairs.js';
import { isSafeGitRefArg, withSafeGitRef } from './ref-guard.js';
import { detectSquashCommit, type GitSquashInfo } from './squash-commit.js';

export { isSafeRemoteName, type GraphRefSelection };

// ─── Types ──────────────────────────────────────────────

export interface GitLogEntry {
  hash: string;
  shortHash: string;
  author: string;
  authorEmail: string;
  /** Absolute author timestamp in milliseconds since Unix epoch. */
  authoredAt: number;
  /** Subject line (first line of the commit message). */
  message: string;
  /** Body text after the subject (blank line separator). Empty when none. */
  body: string;
}

/**
 * A commit log entry enriched with the topology data needed to render a branch
 * graph: parent hashes (the edges) and ref decorations (branch/tag labels).
 * Kept separate from {@link GitLogEntry} so the existing flat History view's
 * data path stays untouched.
 */
/**
 * How a {@link GraphRef} relates to the repo: a local branch (`refs/heads/*`),
 * a remote-tracking branch (`refs/remotes/*`), or a tag (`refs/tags/*`).
 * Classified server-side from `git log --decorate=full` so the UI never has to
 * guess local-vs-remote from the `origin/` naming convention (branch names can
 * themselves contain `/`, making prefix-guessing ambiguous).
 */
export type GraphRefKind = 'local' | 'remote' | 'tag';

/** A single branch/tag decoration on a commit, with its origin classified. */
export interface GraphRef {
  /**
   * Display name: bare branch (`main`, `feat/x`), remote-qualified (`origin/main`),
   * tag name (`v1.0`), or the literal `HEAD` for a detached head.
   */
  name: string;
  kind: GraphRefKind;
  /** Pull request associated with this branch ref, when known. */
  pullRequest?: {
    number: number;
    url: string;
    state: 'OPEN' | 'MERGED' | 'CLOSED';
  };
}

export interface GitGraphLogEntry extends GitLogEntry {
  committer: string;
  committerEmail: string;
  /** Absolute committer timestamp used to keep client-side relative labels fresh. */
  committedAt: string;
  /** Parent commit hashes. 0 = root, 1 = normal, 2+ = merge commit. */
  parentHashes: string[];
  /**
   * A commit just outside the walked revisions: the one a focused branch starts
   * from (or merged in) on the base whose history is hidden. Shown as the end
   * of the branch's line; its own parents are left out.
   */
  boundary?: true;
  /**
   * Branch/tag refs decorating this commit, each tagged with its {@link GraphRefKind}.
   * The redundant symbolic refs `HEAD` and `origin/HEAD` are stripped — `HEAD`
   * just points at the checked-out branch (see {@link headBranch}) and
   * `origin/HEAD` only names the remote default. A detached HEAD keeps a literal
   * `HEAD` entry (kind `local`). Empty when no ref decorates.
   */
  refs: GraphRef[];
  /**
   * The checked-out branch, set only on the commit that `HEAD` points at (null
   * on every other commit and when HEAD is detached). Lets the UI highlight the
   * current branch instead of rendering a separate `HEAD` chip.
   */
  headBranch: string | null;
  /**
   * Set when GitHub made this commit by squash-merging a pull request (see
   * `detectSquashCommit`). A merge commit is told apart by its parents instead.
   */
  squash?: GitSquashInfo;
}

export interface GitRebaseReflogStep {
  hash: string;
  shortHash: string;
  selector: string;
  timestamp: string | null;
  action: 'start' | 'finish' | 'pick' | 'continue' | 'abort' | 'other';
  message: string;
  subject: string;
}

export interface GitRebaseCommitPair {
  originalHash: string;
  originalShortHash: string;
  rebasedHash: string;
  rebasedShortHash: string;
  subject: string;
}

export interface GitRebaseReflogEvent {
  id: string;
  kind: 'rebase';
  label: string;
  branch: string | null;
  onto: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  startHash: string | null;
  startShortHash: string | null;
  finishHash: string | null;
  finishShortHash: string | null;
  completed: boolean;
  steps: GitRebaseReflogStep[];
  commitHashes: string[];
  commitPairs: GitRebaseCommitPair[];
}

export interface CommitFileEntry {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied';
  additions: number;
  deletions: number;
}

export interface FileHistoryEntry {
  hash: string;
  shortHash: string;
  author: string;
  authorEmail: string;
  /** Absolute author timestamp in milliseconds since Unix epoch. */
  authoredAt: number;
  message: string;
  status: CommitFileEntry['status'];
  path: string;
  previousPath: string | null;
}

const STATUS_MAP = new Map<string, CommitFileEntry['status']>([
  ['A', 'added'],
  ['M', 'modified'],
  ['D', 'deleted'],
  ['R', 'renamed'],
  ['C', 'copied'],
]);

const REBASE_REFLOG_RE = /^(.*?rebase.*?)\s+\(([^)]+)\):\s*(.*)$/i;

// ─── Public API ─────────────────────────────────────────

/**
 * Get recent commit log entries.
 * When baseBranch is provided, only shows commits in HEAD that are not in baseBranch
 * (i.e. `git log baseBranch..HEAD`), which is useful for worktree branches.
 */
export function getLog(
  cwd: string,
  limit = 20,
  baseBranch?: string | null,
  skip = 0,
): ResultAsync<GitLogEntry[], DomainError> {
  if (baseBranch && !isSafeGitRefArg(baseBranch)) {
    return errAsync(badRequest(`Invalid git base branch: ${baseBranch}`));
  }
  const native = getNativeGit();
  if (native && !baseBranch && skip === 0) {
    return ResultAsync.fromPromise(
      (async () => {
        const [entries, emailMap] = await Promise.all([
          native.getLog(cwd, limit).catch(() => []),
          fetchEmailMap(cwd, limit, undefined, 0),
        ]);
        return entries.map((e) => ({
          hash: e.hash,
          shortHash: e.shortHash,
          author: e.author,
          authorEmail: emailMap.get(e.hash) ?? '',
          authoredAt: e.authoredAt,
          message: e.message,
          body: e.body ?? '',
        }));
      })(),
      (error) => processError(String(error), 1, ''),
    );
  }
  // Field/record separators so multi-line commit bodies do not break parsing.
  const FIELD_SEP = '\x1f';
  const RECORD_SEP = '\x1e';
  const format = `%H%x1F%h%x1F%an%x1F%ae%x1F%at%x1F%s%x1F%b%x1E`;
  const args = ['log', `--format=${format}`, `-n`, String(limit)];
  if (skip > 0) {
    args.push(`--skip=${skip}`);
  }
  if (baseBranch) {
    args.push('--end-of-options', `${baseBranch}..HEAD`);
  }
  return ResultAsync.fromPromise(
    (async () => {
      const result = await gitRead(args, { cwd, reject: false });
      // Empty repo (no commits yet) returns exit code 128 — treat as empty log
      if (result.exitCode !== 0 || !result.stdout.trim()) return [];
      return result.stdout
        .split(RECORD_SEP)
        .map((record) => record.trim())
        .filter(Boolean)
        .map((record) => {
          const [hash, shortHash, author, authorEmail, authoredAt, message, body = ''] =
            record.split(FIELD_SEP);
          return {
            hash,
            shortHash,
            author,
            authorEmail,
            authoredAt: Number(authoredAt) * 1000,
            message,
            body: body.trim(),
          };
        });
    })(),
    (error) => processError(String(error), 1, ''),
  );
}

/**
 * Parse a `git log --decorate=full %D` decoration string into classified refs
 * plus the current branch. `--decorate=full` keeps the full ref paths
 * (`refs/heads/*`, `refs/remotes/*`, `refs/tags/*`) so each ref's
 * {@link GraphRefKind} is unambiguous — unlike the short form, where a local
 * branch named `feat/x` is indistinguishable from a remote `origin/x`.
 *
 * Drops the two redundant symbolic refs: `HEAD` (replaced by `headBranch`, which
 * the UI highlights) and remote default pointers ending in `/HEAD` such as
 * `refs/remotes/origin/HEAD` (pure noise in a graph). A detached HEAD — the bare
 * token `HEAD` with no arrow — keeps its `HEAD` chip since there's no branch to
 * point at.
 *
 * e.g. `HEAD -> refs/heads/main, refs/remotes/origin/main, refs/remotes/origin/HEAD, tag: refs/tags/v1.0`
 *   → `{ refs: [{name:'main',kind:'local'}, {name:'origin/main',kind:'remote'}, {name:'v1.0',kind:'tag'}], headBranch: 'main' }`
 */
/** A commit's ref chips, and the branch HEAD points at (when on one). */
interface CommitRefs {
  refs: GraphRef[];
  headBranch: string | null;
}

function parseRefs(decoration: string): CommitRefs {
  const trimmed = decoration.trim();
  if (!trimmed) return { refs: [], headBranch: null };
  const refs: GraphRef[] = [];
  let headBranch: string | null = null;
  const stripHeads = (full: string) => full.replace(/^refs\/heads\//, '');
  for (const raw of trimmed.split(',')) {
    const token = raw.trim();
    if (!token || token === 'grafted' || token === 'replaced') continue;
    if (token.startsWith('HEAD -> ')) {
      // Current branch — record it and emit only the branch chip (drop `HEAD`).
      headBranch = stripHeads(token.slice('HEAD -> '.length).trim());
      refs.push({ name: headBranch, kind: 'local' });
    } else if (token === 'HEAD') {
      // Detached HEAD: no branch to highlight, keep the literal chip.
      refs.push({ name: 'HEAD', kind: 'local' });
    } else if (token.startsWith('tag: ')) {
      refs.push({
        name: token.slice('tag: refs/tags/'.length).trim(),
        kind: 'tag',
      });
    } else if (token.startsWith('refs/remotes/')) {
      const name = token.slice('refs/remotes/'.length).trim();
      // Remote default-branch pointer (e.g. `origin/HEAD`) — redundant, drop it.
      if (name.endsWith('/HEAD')) continue;
      refs.push({ name, kind: 'remote' });
    } else if (token.startsWith('refs/heads/')) {
      refs.push({ name: stripHeads(token), kind: 'local' });
    } else {
      // Fallback for any decoration we didn't anticipate — treat as a local chip.
      refs.push({ name: token, kind: 'local' });
    }
  }
  return { refs, headBranch };
}

/**
 * Get commit log entries enriched with parent hashes and ref decorations for
 * rendering a branch graph. Ordered by commit date (`--date-order`) so commits
 * from divergent branches interleave by timestamp — matching GitKraken's
 * default. This is what makes an unmerged side branch read as a long parallel
 * lane (its commits visually alternate with trunk commits row by row) rather
 * than as a compact block stacked above its merge-base, which is what
 * `--topo-order` produces. `--date-order` still never shows a parent before all
 * of its children, the one invariant the lane layout (`computeGraphRows`)
 * needs. When `all` is set, walks refs except internal T3 checkpoints so divergent / unmerged
 * branches appear; otherwise walks HEAD only. Walked in-process by the native
 * module when it has `getGraphLog` (same commits, order and fields), else by
 * `git log`; always by `git log` with `boundary`, whose marks only git gives.
 */
/**
 * Every branch and remote-tracking branch with the commit it points at; remote
 * `HEAD` aliases are left out.
 */
export function listBranchRefs(cwd: string): ResultAsync<BranchRefTip[], DomainError> {
  return ResultAsync.fromPromise(
    gitRead(['for-each-ref', '--format=%(refname)%09%(objectname)', 'refs/heads', 'refs/remotes'], {
      cwd,
      reject: false,
    }),
    (error) => processError(String(error)),
  ).map((result) =>
    result.exitCode !== 0
      ? []
      : result.stdout.split('\n').flatMap((line): BranchRefTip[] => {
          const [ref, tip] = line.trim().split('\t');
          return ref && tip && !ref.endsWith('/HEAD') ? [{ ref, tip }] : [];
        }),
  );
}

/** A branch or remote-tracking ref and the commit it points at. */
export interface BranchRefTip {
  /** Full ref name, e.g. `refs/heads/feat/x` or `refs/remotes/origin/feat/x`. */
  ref: string;
  /** Hash of the commit the ref points at. */
  tip: string;
}

/** An author of the commits a graph walk reaches. */
export interface GitGraphAuthor {
  name: string;
  email: string;
  /** Commits of this author in the walk. */
  commits: number;
}

/**
 * Every author of the commits a graph walk reaches, in one `git log` pass, most
 * commits first. Authors are told apart like the graph's author filter does: by
 * email (case-insensitive), by name when a commit has no email. Names and emails
 * are the raw `%an` / `%ae` (no mailmap), the same fields the graph log returns.
 */
export function getGraphAuthors(
  cwd: string,
  walk: GraphWalk = {},
): ResultAsync<GitGraphAuthor[], DomainError> {
  if ((walk.revisions ?? []).some((rev) => !isSafeGitRefArg(rev))) {
    return errAsync(badRequest('Invalid graph revision'));
  }
  const args = ['log', '--format=%an%x1F%ae', ...graphWalkArgs(walk)];
  return ResultAsync.fromPromise(
    (async () => {
      const result = await gitRead(args, { cwd, reject: false });
      // Empty repo (no commits yet) returns exit code 128: no authors.
      if (result.exitCode !== 0) return [];
      const byIdentity = new Map<string, GitGraphAuthor>();
      for (const line of result.stdout.split('\n')) {
        const [rawName = '', rawEmail = ''] = line.split('\x1f');
        const name = rawName.trim();
        const email = rawEmail.trim();
        const identity = email.toLowerCase() || name;
        if (!identity) continue;
        const known = byIdentity.get(identity);
        if (known) known.commits += 1;
        else byIdentity.set(identity, { name, email, commits: 1 });
      }
      return [...byIdentity.values()].sort((a, b) => b.commits - a.commits);
    })(),
    (error) => processError(String(error), 1, ''),
  );
}

/** The fields of one graph commit, from `git log` or the native walk. */
interface RawGraphCommit {
  /** A `--boundary` commit: its parents are the hidden base, so they are dropped. */
  boundary: boolean;
  hash: string;
  shortHash: string;
  author: string;
  authorEmail: string;
  authoredAtSeconds: number;
  committer: string;
  committerEmail: string;
  committedAt: string;
  parentHashes: string[];
  /** `%D` with `--decorate=full`. */
  decoration: string;
  message: string;
  body: string;
}

function graphLogEntry(raw: RawGraphCommit): GitGraphLogEntry {
  const { refs, headBranch } = parseRefs(raw.decoration);
  const squash = detectSquashCommit({
    message: raw.message,
    body: raw.body,
    committerEmail: raw.committerEmail,
    parentHashes: raw.parentHashes,
  });
  return {
    hash: raw.hash,
    shortHash: raw.shortHash,
    author: raw.author,
    authorEmail: raw.authorEmail,
    authoredAt: raw.authoredAtSeconds * 1000,
    committer: raw.committer,
    committerEmail: raw.committerEmail,
    committedAt: raw.committedAt.replace(/\+00:00$/, 'Z'),
    message: raw.message,
    body: raw.body.trim(),
    // A boundary ends the line: what is under it is the hidden base.
    parentHashes: raw.boundary ? [] : raw.parentHashes,
    refs,
    headBranch,
    ...(squash ? { squash } : null),
    ...(raw.boundary ? { boundary: true as const } : null),
  };
}

export function getGraphLog(
  cwd: string,
  opts: {
    limit?: number;
    skip?: number;
    all?: boolean;
    /**
     * With `all`: full ref names left out of the traversal (e.g. branches whose
     * PR is merged). Their commits still show when another ref reaches them.
     */
    excludeRefs?: readonly string[];
    /** With `all`: the refs to walk instead of every ref (`GraphRefSelection`). */
    refs?: GraphRefSelection;
    /**
     * Revisions to walk instead of HEAD or `--all` (from `resolveGraphFocus`):
     * full ref names and `^<hash>` exclusions. Overrides `all`.
     */
    revisions?: readonly string[];
    /**
     * With `revisions` that exclude a base: also return the excluded commits the
     * walked ones descend from, after the commits and marked `boundary`. Only
     * when the page reaches the end of the walk: git also marks as boundaries
     * the commits a page limit cuts off, which are not the base.
     */
    boundary?: boolean;
  } = {},
): ResultAsync<GitGraphLogEntry[], DomainError> {
  const { limit = 50, skip = 0, all = false, excludeRefs = [], revisions = [], refs } = opts;
  const withBoundary = opts.boundary === true && revisions.length > 0;
  if (revisions.some((rev) => !isSafeGitRefArg(rev))) {
    return errAsync(badRequest('Invalid graph revision'));
  }
  const FIELD_SEP = '\x1f';
  const RECORD_SEP = '\x1e';
  // hash, shortHash, author, author email, author timestamp, committer,
  // committer email, committer timestamp, parents (space-sep), refs (%D),
  // subject, body.
  // The displayed timestamp uses the COMMITTER date (%cI), not the author date:
  // rows are sorted by `--date-order` (committer timestamp), so their labels
  // remain monotonic even for rebased or cherry-picked commits.
  // `%m` comes first: `-` on a boundary commit, `>` on a walked one.
  const format = `%m%x1F%H%x1F%h%x1F%an%x1F%ae%x1F%at%x1F%cn%x1F%ce%x1F%cI%x1F%P%x1F%D%x1F%s%x1F%b%x1E`;
  // `--decorate=full` keeps full ref paths in `%D` so parseRefs can classify
  // each ref as local/remote/tag without guessing from the `origin/` convention.
  const args = [
    'log',
    '--date-order',
    '--decorate=full',
    `--format=${format}`,
    '-n',
    String(limit),
  ];
  if (skip > 0) args.push(`--skip=${skip}`);
  if (withBoundary) args.push('--boundary');
  args.push(...graphWalkArgs({ all, excludeRefs, revisions, refs }));
  // `--boundary` marks only git gives: the native walk has no boundary commits.
  const native = withBoundary ? undefined : getNativeGit()?.getGraphLog;
  return ResultAsync.fromPromise(
    (async () => {
      if (native) {
        const options = { limit, skip, ...nativeGraphWalk({ all, excludeRefs, revisions, refs }) };
        const entries = await native(cwd, options).catch(() => null);
        if (entries) {
          return entries.map((entry) =>
            graphLogEntry({
              ...entry,
              authoredAtSeconds: entry.authoredAt,
              message: entry.subject,
              boundary: false,
            }),
          );
        }
      }
      const result = await gitRead(args, { cwd, reject: false });
      // Empty repo (no commits yet) returns exit code 128 — treat as empty log
      if (result.exitCode !== 0 || !result.stdout.trim()) return [];
      const entries = result.stdout
        .split(RECORD_SEP)
        .map((record) => record.trim())
        .filter(Boolean)
        .map((record): GitGraphLogEntry => {
          const [
            mark,
            hash,
            shortHash,
            author,
            authorEmail,
            authoredAt,
            committer,
            committerEmail,
            committedAt,
            parents = '',
            refs = '',
            message,
            body = '',
          ] = record.split(FIELD_SEP);
          return graphLogEntry({
            boundary: mark === '-',
            hash,
            shortHash,
            author,
            authorEmail,
            authoredAtSeconds: Number(authoredAt),
            committer,
            committerEmail,
            committedAt,
            parentHashes: parents.trim().split(' ').filter(Boolean),
            decoration: refs,
            message,
            body,
          });
        });
      if (!withBoundary) return entries;
      const walked = entries.filter((entry) => !entry.boundary);
      // A full page was cut by its limit: its boundaries are the next page's commits.
      return walked.length >= limit ? walked : entries;
    })(),
    (error) => processError(String(error), 1, ''),
  );
}

/**
 * The rebases recorded in the `HEAD` reflog of every checkout of the
 * repository, newest first, up to `limit` rebase steps. Git keeps one `HEAD`
 * reflog per worktree, so reading only that of `cwd` made the graph's rebase
 * links depend on which checkout asked. The reflog is kept separate from the
 * commit graph: it records local ref movement and expires over time, while the
 * graph records durable commit topology.
 */
export function getRebaseReflogEvents(
  cwd: string,
  opts: { limit?: number } = {},
): ResultAsync<GitRebaseReflogEvent[], DomainError> {
  const { limit = 200 } = opts;
  const FIELD_SEP = '\x1f';
  const RECORD_SEP = '\x1e';
  const format = `%H%x1F%h%x1F%gd%x1F%gs%x1E`;
  return ResultAsync.fromPromise(
    (async () => {
      const { repository, heads } = await rebasedHeads(cwd);
      if (heads.length === 0) return [];
      const result = await gitRead(
        [
          'log',
          '-g',
          '--date=iso-strict',
          // `-n` counts the rebase steps, not every reflog entry.
          '--grep-reflog=rebase',
          `--format=${format}`,
          '-n',
          String(limit),
          ...heads,
          '--',
        ],
        { cwd, reject: false },
      );
      if (result.exitCode !== 0 || !result.stdout.trim()) return [];
      const steps = result.stdout
        .split(RECORD_SEP)
        .map((record) => record.trim())
        .filter(Boolean)
        .map((record) => {
          const [hash, shortHash, selector, subject] = record.split(FIELD_SEP);
          return parseRebaseReflogStep({ hash, shortHash, selector, subject });
        })
        .filter((step): step is GitRebaseReflogStep => step !== null);
      const events = rebaseEventsOfCheckouts(steps);
      return enrichRebaseEventsWithCommitPairs(cwd, events, limit * 5, repository);
    })(),
    (error) => processError(String(error), 1, ''),
  );
}

/**
 * Group the steps of several checkouts' reflogs, which git interleaves by date:
 * two checkouts may rebase at the same time, so each reflog is grouped alone.
 */
function rebaseEventsOfCheckouts(stepsNewestFirst: GitRebaseReflogStep[]): GitRebaseReflogEvent[] {
  const byReflog = new Map<string, GitRebaseReflogStep[]>();
  for (const step of stepsNewestFirst) {
    const reflog = step.selector.split('@{')[0];
    const steps = byReflog.get(reflog);
    if (steps) steps.push(step);
    else byReflog.set(reflog, [step]);
  }
  const endOf = (event: GitRebaseReflogEvent) =>
    Date.parse(event.finishedAt ?? event.startedAt ?? '') || 0;
  return [...byReflog.values()]
    .flatMap(groupRebaseReflogSteps)
    .sort((a, b) => endOf(b) - endOf(a) || (a.id < b.id ? -1 : 1));
}

function parseRebaseReflogStep(raw: {
  hash: string;
  shortHash: string;
  selector: string;
  subject: string;
}): GitRebaseReflogStep | null {
  const match = REBASE_REFLOG_RE.exec(raw.subject);
  if (!match) return null;
  const action = normalizeRebaseAction(match[2]);
  return {
    hash: raw.hash,
    shortHash: raw.shortHash,
    selector: raw.selector,
    timestamp: parseReflogTimestamp(raw.selector),
    action,
    message: match[3].trim(),
    subject: raw.subject,
  };
}

function normalizeRebaseAction(action: string): GitRebaseReflogStep['action'] {
  const normalized = action.trim().toLowerCase();
  if (
    normalized === 'start' ||
    normalized === 'finish' ||
    normalized === 'pick' ||
    normalized === 'continue' ||
    normalized === 'abort'
  ) {
    return normalized;
  }
  return 'other';
}

function parseReflogTimestamp(selector: string): string | null {
  return selector.match(/@\{(.+)\}$/)?.[1] ?? null;
}

function groupRebaseReflogSteps(stepsNewestFirst: GitRebaseReflogStep[]): GitRebaseReflogEvent[] {
  const events: GitRebaseReflogEvent[] = [];
  let active: GitRebaseReflogStep[] = [];

  for (const step of [...stepsNewestFirst].reverse()) {
    if (step.action === 'start') {
      if (active.length > 0) events.push(buildRebaseEvent(active));
      active = [step];
      continue;
    }

    if (active.length === 0) {
      active = [step];
    } else {
      active.push(step);
    }

    if (step.action === 'finish' || step.action === 'abort') {
      events.push(buildRebaseEvent(active));
      active = [];
    }
  }

  if (active.length > 0) events.push(buildRebaseEvent(active));
  return events.reverse();
}

function buildRebaseEvent(steps: GitRebaseReflogStep[]): GitRebaseReflogEvent {
  const start = steps.find((step) => step.action === 'start') ?? null;
  const finish =
    [...steps].reverse().find((step) => step.action === 'finish' || step.action === 'abort') ??
    null;
  const uniqueCommitHashes = [
    ...new Set(steps.flatMap((s) => (s.action !== 'start' ? [s.hash] : []))),
  ];
  const id = `${start?.selector ?? steps[0]?.selector ?? 'rebase'}..${finish?.selector ?? steps.at(-1)?.selector ?? 'open'}`;
  return {
    id,
    kind: 'rebase',
    label: rebaseLabelFor(steps),
    branch: finish ? branchFromFinishMessage(finish.message) : null,
    onto: start ? ontoFromStartMessage(start.message) : null,
    startedAt: start?.timestamp ?? steps[0]?.timestamp ?? null,
    finishedAt: finish?.timestamp ?? null,
    startHash: start?.hash ?? null,
    startShortHash: start?.shortHash ?? null,
    finishHash: finish?.hash ?? null,
    finishShortHash: finish?.shortHash ?? null,
    completed: finish?.action === 'finish',
    steps,
    commitHashes: uniqueCommitHashes,
    commitPairs: [],
  };
}

function rebaseLabelFor(steps: GitRebaseReflogStep[]): string {
  const subject =
    steps.find((step) => step.subject.toLowerCase().includes('rebase'))?.subject ?? '';
  return subject.split('(')[0]?.trim() || 'rebase';
}

function branchFromFinishMessage(message: string): string | null {
  const ref = message.match(/returning to refs\/heads\/(.+)$/)?.[1];
  return ref ?? null;
}

function ontoFromStartMessage(message: string): string | null {
  return message.match(/^checkout (.+)$/)?.[1] ?? null;
}

async function fetchEmailMap(
  cwd: string,
  limit: number,
  baseBranch: string | null | undefined,
  skip: number,
): Promise<Map<string, string>> {
  const SEP = '@@SEP@@';
  const args = ['log', `--format=%H${SEP}%ae`, '-n', String(limit)];
  if (skip > 0) args.push(`--skip=${skip}`);
  if (baseBranch) args.push('--end-of-options', `${baseBranch}..HEAD`);
  const result = await gitRead(args, { cwd, reject: false });
  const map = new Map<string, string>();
  if (result.exitCode !== 0 || !result.stdout.trim()) return map;
  for (const line of result.stdout.trim().split('\n')) {
    const [hash, email] = line.split(SEP);
    if (hash) map.set(hash, email ?? '');
  }
  return map;
}

/** Most commits not on a remote that are marked, newest first. */
const MAX_UNPUSHED = 5000;

/**
 * Get the set of commit hashes that exist locally but not on any remote: those
 * of every local branch and of every checkout's `HEAD` (one may be detached),
 * so the answer is the same from any checkout of the repository. Useful for
 * marking unpushed commits in the log UI. How far ONE branch is ahead is not
 * this: see the status summary.
 */
export function getUnpushedHashes(cwd: string): ResultAsync<Set<string>, DomainError> {
  return ResultAsync.fromPromise(
    (async () => {
      const native = getNativeGit()?.getLocalOnlyHashes;
      if (native) {
        try {
          return new Set(await native(cwd, MAX_UNPUSHED));
        } catch {
          // Native module failed — fall through to CLI
        }
      }
      const result = await gitRead(
        [
          'rev-list',
          '-n',
          String(MAX_UNPUSHED),
          '--ignore-missing',
          '--branches',
          ...(await checkoutHeads(cwd)),
          '--not',
          '--remotes',
        ],
        { cwd, reject: false },
      );
      if (result.exitCode !== 0 || !result.stdout.trim()) return new Set<string>();
      return new Set(result.stdout.trim().split('\n'));
    })(),
    (error) => processError(String(error), 1, ''),
  );
}

/**
 * Get the set of commit hashes that exist on remote-tracking refs but not on
 * any local branch. Useful for marking commits that need to be pulled.
 */
export function getUnpulledHashes(cwd: string): ResultAsync<Set<string>, DomainError> {
  return ResultAsync.fromPromise(
    (async () => {
      const native = getNativeGit();
      if (native?.getUnpulledHashes) {
        try {
          const hashes = await native.getUnpulledHashes(cwd);
          return new Set(hashes);
        } catch {
          // Native module failed — fall through to CLI
        }
      }
      const result = await gitRead(['rev-list', '--remotes', '--not', '--branches'], {
        cwd,
        reject: false,
      });
      if (result.exitCode !== 0 || !result.stdout.trim()) return new Set<string>();
      return new Set(result.stdout.trim().split('\n'));
    })(),
    (error) => processError(String(error), 1, ''),
  );
}

/**
 * Get the full commit message body (everything after the subject line) for a single commit.
 */
export function getCommitBody(cwd: string, hash: string): ResultAsync<string, DomainError> {
  return withSafeGitRef(hash, 'commit', () => {
    const native = getNativeGit();
    const body = native
      ? native.getCommitBody(cwd, hash)
      : gitRead(['log', '-1', '--format=%b', '--end-of-options', hash], {
          cwd,
          reject: false,
        }).then((r) => (r.exitCode === 0 ? r.stdout.trim() : ''));
    return ResultAsync.fromPromise(body, (error) => processError(String(error), 1, ''));
  });
}

/**
 * Get changed files for a specific commit (file list + line stats).
 */
export function getCommitFiles(
  cwd: string,
  hash: string,
): ResultAsync<CommitFileEntry[], DomainError> {
  return withSafeGitRef(hash, 'commit', () => getCommitFilesUnchecked(cwd, hash));
}

function getCommitFilesUnchecked(
  cwd: string,
  hash: string,
): ResultAsync<CommitFileEntry[], DomainError> {
  const native = getNativeGit();
  if (native) {
    return ResultAsync.fromPromise(
      native.getCommitFiles(cwd, hash).then((files) =>
        files.map((f) => ({
          path: f.path,
          // SAFETY: the native getCommitFiles (native-git/src/commit_info.rs)
          // only emits 'added', 'deleted' or 'modified'; napi types it as string.
          status: (f.status as CommitFileEntry['status']) || 'modified',
          additions: f.additions,
          deletions: f.deletions,
        })),
      ),
      (error) => processError(String(error), 1, ''),
      // In a partial clone the CLI fetches the blobs the native module reports missing.
    ).orElse(() => getCommitFilesCli(cwd, hash));
  }
  return getCommitFilesCli(cwd, hash);
}

function getCommitFilesCli(cwd: string, hash: string): ResultAsync<CommitFileEntry[], DomainError> {
  return ResultAsync.fromPromise(
    (async () => {
      // Run both commands in parallel
      const [nameStatusResult, numstatResult] = await Promise.all([
        gitRead(['diff-tree', '--no-commit-id', '-r', '--name-status', '--end-of-options', hash], {
          cwd,
          reject: false,
        }),
        gitRead(['diff-tree', '--no-commit-id', '-r', '--numstat', '--end-of-options', hash], {
          cwd,
          reject: false,
        }),
      ]);

      for (const result of [nameStatusResult, numstatResult]) {
        if (result.exitCode !== 0) throw new Error(result.stderr.trim() || 'git diff-tree failed');
      }

      // Parse numstat into a map: path → { additions, deletions }
      const statMap = new Map<string, { additions: number; deletions: number }>();
      if (numstatResult.stdout.trim()) {
        for (const line of numstatResult.stdout.trim().split('\n')) {
          const parts = line.split('\t');
          if (parts.length >= 3) {
            const additions = parts[0] === '-' ? 0 : parseInt(parts[0], 10) || 0;
            const deletions = parts[1] === '-' ? 0 : parseInt(parts[1], 10) || 0;
            const path = parts.slice(2).join('\t'); // handle paths with tabs
            statMap.set(path, { additions, deletions });
          }
        }
      }

      // Parse name-status
      const files: CommitFileEntry[] = [];
      for (const line of nameStatusResult.stdout.trim().split('\n')) {
        if (!line) continue;
        const parts = line.split('\t');
        if (parts.length < 2) continue;
        const statusChar = parts[0][0]; // R100 → R, etc.
        const status = STATUS_MAP.get(statusChar) || 'modified';
        // For renames/copies, use the destination path (parts[2])
        const path =
          parts.length >= 3 && (statusChar === 'R' || statusChar === 'C') ? parts[2] : parts[1];
        const stats = statMap.get(path) || { additions: 0, deletions: 0 };
        files.push({ path, status, ...stats });
      }
      return files;
    })(),
    (error) => processError(String(error), 1, ''),
  );
}

/**
 * Return the commit history for one file, following renames so the list can
 * show both movement/rename commits and the original creation commit.
 */
export function getFileHistory(
  filePath: string,
  limit = 50,
): ResultAsync<FileHistoryEntry[], DomainError> {
  const COMMIT_PREFIX = 'FUNNY_FILE_HISTORY_COMMIT';
  const format = `${COMMIT_PREFIX}%x1F%H%x1F%h%x1F%an%x1F%ae%x1F%at%x1F%s`;

  return ResultAsync.fromPromise(
    (async () => {
      const repoRootResult = await gitRead(['rev-parse', '--show-toplevel'], {
        cwd: dirname(filePath),
        reject: false,
      });
      if (repoRootResult.exitCode !== 0) return [];

      const repoRoot = repoRootResult.stdout.trim();
      const repoPath = relative(repoRoot, filePath).replaceAll('\\', '/');
      if (!repoPath || repoPath.startsWith('..')) return [];

      const result = await gitRead(
        [
          'log',
          '--follow',
          '--find-renames',
          `--format=${format}`,
          '--name-status',
          '-n',
          String(limit),
          '--',
          repoPath,
        ],
        { cwd: repoRoot, reject: false, maxOutputBytes: 1024 * 1024 },
      );
      if (result.exitCode !== 0 || !result.stdout.trim()) return [];
      return parseFileHistoryLog(result.stdout, COMMIT_PREFIX);
    })(),
    (error) => processError(String(error), 1, ''),
  );
}

function parseFileHistoryLog(stdout: string, commitPrefix: string): FileHistoryEntry[] {
  const entries: FileHistoryEntry[] = [];
  let current: Omit<FileHistoryEntry, 'status' | 'path' | 'previousPath'> | null = null;

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    if (line.startsWith(commitPrefix)) {
      const [, hash, shortHash, author, authorEmail, authoredAt, message] = line.split('\x1f');
      current = {
        hash,
        shortHash,
        author,
        authorEmail,
        authoredAt: Number(authoredAt) * 1000,
        message,
      };
      continue;
    }
    if (!current) continue;

    const change = parseFileHistoryNameStatus(line);
    if (!change) continue;
    entries.push({ ...current, ...change });
  }

  return entries;
}

function parseFileHistoryNameStatus(
  line: string,
): Pick<FileHistoryEntry, 'status' | 'path' | 'previousPath'> | null {
  const parts = line.split('\t');
  if (parts.length < 2) return null;
  const statusChar = parts[0][0];
  const status = STATUS_MAP.get(statusChar) || 'modified';
  if ((statusChar === 'R' || statusChar === 'C') && parts.length >= 3) {
    return { status, previousPath: parts[1], path: parts[2] };
  }
  return { status, previousPath: null, path: parts[1] };
}

/**
 * Get the diff for a single file within a specific commit.
 */
export function getCommitFileDiff(
  cwd: string,
  hash: string,
  filePath: string,
): ResultAsync<string, DomainError> {
  return withSafeGitRef(hash, 'commit', () => {
    const native = getNativeGit();
    const cliArgs = ['diff-tree', '-p', '--no-commit-id', '--end-of-options', hash];
    const diff = native
      ? native.getCommitFileDiff(cwd, hash, filePath)
      : gitRead([...cliArgs, '--', filePath], {
          cwd,
          reject: false,
          maxOutputBytes: LARGE_OUTPUT_BYTES,
        }).then((r) => (r.exitCode === 0 ? r.stdout : ''));
    return ResultAsync.fromPromise(diff, (error) => processError(String(error), 1, ''));
  });
}
