/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 */

import {
  getDefaultBranch,
  getGraphLog,
  getGraphAuthors,
  getBranchUncommittedStats,
  listBranchRefs,
  resolveGraphFocus,
  getRebaseReflogEvents,
  getUnpushedHashes,
  getCommitBody,
  getCommitFiles,
  getCommitFileDiff,
  getUnpulledHashes,
  isSafeRemoteName,
  listRemotes,
  type BranchPRInfo,
  type BranchRefTip,
  type GitGraphLogEntry,
  type GraphFocus,
  type GraphRef,
  type GraphRefSelection,
} from '@funny/core/git';
import { type DomainError } from '@funny/shared/errors';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import type { TelemetryAttributes } from '../../lib/telemetry.js';
import { requestSpan } from '../../middleware/tracing.js';
import { resolveIdentity, resolveThreadIdentity } from '../../services/git-service.js';
import { watchHistory } from '../../services/git-watcher-service.js';
import type { RuntimeThreadRecord } from '../../services/server-interfaces.js';
import { wsBroker } from '../../services/ws-broker.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { resultToResponse } from '../../utils/result-response.js';
import { requireThread, steerFromContext } from '../../utils/route-helpers.js';
import { parseQuery, queryBoolean } from '../../validation/request.js';
import { gitRefSchema, validate } from '../../validation/schemas.js';
import {
  answerPathDiff,
  onBothCheckouts,
  traced,
  type Checkout,
  type ThreadGitTarget,
  withProjectCheckout,
  withThreadCheckout,
} from './checkout-route.js';
import {
  getLastKnownPR,
  getListedPR,
  getRememberedPR,
  requireGitWorkingTree,
  requireProjectCwd,
  schedulePRLookups,
} from './helpers.js';

export const logRoutes = new Hono<HonoEnv>();

// Security (M7): every `/commit/:hash/*` handler passes `:hash` positionally to
// git (`log`, `diff-tree`). Validate it once here so a value such as
// `--output=/tmp/x` can never reach git as an option. Registered before the
// handlers so it runs first for both the project and thread variants.
const validateCommitHashParam: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const parsed = validate(gitRefSchema, c.req.param('hash'));
  if (parsed.isErr()) return resultToResponse(c, parsed);
  return next();
};
logRoutes.use('/project/:projectId/commit/:hash/*', validateCommitHashParam);
logRoutes.use('/:threadId/commit/:hash/*', validateCommitHashParam);

// ─── Shared helpers ─────────────────────────────────────
// The project-scoped and thread-scoped log endpoints are structurally
// identical — only the cwd resolver (and, for the flat log, the baseBranch)
// differ. These helpers hold the parsing, tracing, and response-shaping logic
// so the handlers below stay thin and the response shape lives in one place.

interface LogPaging {
  limit: number;
  skip: number;
}

/** One page of the log, with the look-ahead entry trimmed. */
interface LogPayload<E> {
  entries: E[];
  hasMore: boolean;
  unpushedHashes: string[];
  unpulledHashes: string[];
}

/**
 * Pure paging parse: `limit` defaults to 50 and is capped at 200; an unparseable
 * value falls back to 20. `skip` defaults to 0 and is floored at 0. Exported for
 * unit testing — handlers use {@link parseLogPaging} which reads the query string.
 */
export function parseLogPagingFrom(
  limitRaw: string | undefined,
  skipRaw: string | undefined,
): LogPaging {
  const limit = limitRaw ? Math.min(parseInt(limitRaw, 10) || 20, 200) : 50;
  const skip = skipRaw ? Math.max(parseInt(skipRaw, 10) || 0, 0) : 0;
  return { limit, skip };
}

/** Parse the shared `limit` and `skip` query params off a request context. */
function parseLogPaging(c: Context<HonoEnv>): LogPaging {
  return parseLogPagingFrom(c.req.query('limit'), c.req.query('skip'));
}

/**
 * Pure response shaping. The fetch over-reads by one entry (`limit + 1`) so we
 * can report `hasMore` without a second query; this trims that look-ahead entry
 * and projects the unpushed hashes that fall within the returned window. Exported
 * for unit testing — handlers use {@link respondWithLog} which wraps this in `c.json`.
 */
export function buildLogPayload<E extends { hash: string }>(
  entries: E[],
  unpushedSet: Set<string>,
  unpulledSet: Set<string>,
  limit: number,
): LogPayload<E> {
  const hasMore = entries.length > limit;
  const trimmed = hasMore ? entries.slice(0, limit) : entries;
  const unpushedHashes = trimmed.filter((e) => unpushedSet.has(e.hash)).map((e) => e.hash);
  const unpulledHashes = trimmed.filter((e) => unpulledSet.has(e.hash)).map((e) => e.hash);
  return { entries: trimmed, hasMore, unpushedHashes, unpulledHashes };
}

/**
 * Fetch the set of unpushed commit hashes inside a request span. The unpushed
 * badges are accessory to the log, so a failure degrades to an empty set rather
 * than failing the whole request — but we log the failure (per the Abbacchio
 * logging policy) so a recurring degradation isn't silently invisible.
 */
async function fetchUnpushedSpanned(
  c: Context<HonoEnv>,
  cwd: string,
  attrs: TelemetryAttributes,
): Promise<Set<string>> {
  const span = requestSpan(c, 'git.unpushed_hashes', attrs);
  const r = await getUnpushedHashes(cwd);
  span.end(r.isOk() ? 'ok' : 'error', r.isErr() ? r.error.message : undefined);
  if (r.isErr()) {
    log.warn('getUnpushedHashes failed; treating as no unpushed commits', {
      namespace: 'git-log-route',
      error: r.error.message,
      ...attrs,
    });
    return new Set<string>();
  }
  return r.value;
}

/**
 * Fetch the set of incoming commit hashes inside a request span. Like unpushed
 * badges, this is accessory metadata and degrades to an empty set on failure.
 */
async function fetchUnpulledSpanned(
  c: Context<HonoEnv>,
  cwd: string,
  attrs: TelemetryAttributes,
): Promise<Set<string>> {
  const span = requestSpan(c, 'git.unpulled_hashes', attrs);
  const r = await getUnpulledHashes(cwd);
  span.end(r.isOk() ? 'ok' : 'error', r.isErr() ? r.error.message : undefined);
  if (r.isErr()) {
    log.warn('getUnpulledHashes failed; treating as no unpulled commits', {
      namespace: 'git-log-route',
      error: r.error.message,
      ...attrs,
    });
    return new Set<string>();
  }
  return r.value;
}

/** Send the shared log response, or convert an upstream error into an HTTP response. */
function respondWithLog<E extends { hash: string }>(
  c: Context<HonoEnv>,
  result: Result<E[], DomainError>,
  unpushedSet: Set<string>,
  unpulledSet: Set<string>,
  limit: number,
) {
  if (result.isErr()) return resultToResponse(c, result);
  return c.json(buildLogPayload(result.value, unpushedSet, unpulledSet, limit));
}

type GraphRefPullRequest = NonNullable<GraphRef['pullRequest']>;

function branchNameForGraphPRLookup(ref: GraphRef): string | null {
  if (ref.kind === 'tag' || ref.name === 'HEAD') return null;
  if (ref.kind === 'local') return ref.name;
  const slashIndex = ref.name.indexOf('/');
  return slashIndex >= 0 ? ref.name.slice(slashIndex + 1) : ref.name;
}

function toGraphRefPullRequest(pr: BranchPRInfo): GraphRefPullRequest {
  return {
    number: pr.prNumber,
    url: pr.prUrl,
    state: pr.prState,
  };
}

function samePR(a: BranchPRInfo | null, b: BranchPRInfo | null): boolean {
  if (!a || !b) return a === b;
  return a.prNumber === b.prNumber && a.prUrl === b.prUrl && a.prState === b.prState;
}

/** Who to tell when a PR looked up after the response changes the graph. */
interface GraphPRAudience {
  userId: string;
  projectId: string;
  /** Empty for the project-scoped graph. */
  threadId: string;
}

/** Hint the client that the graph it was served is missing (or has a stale) PR badge. */
function emitGraphPRChanged({ userId, projectId, threadId }: GraphPRAudience): void {
  wsBroker.emitToUser(userId, {
    type: 'git:refs-updated',
    threadId,
    data: { projectId, changed: ['history'] },
  });
}

/**
 * A graph shows the stats of every checkout, and its agents keep changing
 * them: one hint per view in this time, so a visible graph does not ask (and
 * scan) in a loop. It names the branches that changed in that time, so that
 * the client asks for those alone and the other checkouts are not scanned.
 */
const UNCOMMITTED_STATS_NOTICE_MS = 2_000;
/** The changed branches of each view's pending hint. */
const pendingStatsNotices = new Map<string, Set<string>>();

/** Hint the client that branch stats it was served stale have changed. */
function notifyUncommittedStatsChanged(
  userId: string,
  ids: Checkout['ids'],
): (branch: string) => void {
  const threadId = 'threadId' in ids ? ids.threadId : '';
  const projectId = 'projectId' in ids ? ids.projectId : '';
  const key = [userId, projectId, threadId].join('|');
  return (branch) => {
    const pending = pendingStatsNotices.get(key);
    if (pending) {
      pending.add(branch);
      return;
    }
    const branches = new Set([branch]);
    pendingStatsNotices.set(key, branches);
    setTimeout(() => {
      pendingStatsNotices.delete(key);
      wsBroker.emitToUser(userId, {
        type: 'git:refs-updated',
        threadId,
        data: { projectId, changed: ['uncommitted-stats'], branches: [...branches] },
      });
    }, UNCOMMITTED_STATS_NOTICE_MS);
  };
}

/** Branch names of the refs in the graph that may have a PR. */
function graphBranches(entries: GitGraphLogEntry[]): Set<string> {
  const branches = new Set<string>();
  for (const entry of entries) {
    for (const ref of entry.refs) {
      const branch = branchNameForGraphPRLookup(ref);
      if (branch) branches.add(branch);
    }
  }
  return branches;
}

/**
 * Tells the client to reload the graph at most once for one request's lookups:
 * a listing answers hundreds of branches in the same tick, and each reload
 * re-reads every answer from the cache anyway.
 */
function graphPRChangeNotifier(audience: GraphPRAudience): () => void {
  let notified = false;
  return () => {
    if (notified) return;
    notified = true;
    emitGraphPRChanged(audience);
  };
}

/** The checkout and credentials a graph asks for its pull requests with. */
interface GraphPRSource {
  path: string;
  ghEnv: Record<string, string> | undefined;
}

/**
 * The PR to show for each branch right now. A fresh cache entry is used as is;
 * an expired one is shown while a background lookup revalidates it, and a
 * branch never looked up shows none yet. When a lookup answers differently from
 * what was served, the client is told to reload the graph.
 */
function servedPRsForBranches(
  prs: GraphPRSource,
  branches: Set<string>,
  audience: GraphPRAudience,
): Map<string, BranchPRInfo | null> {
  const served = new Map<string, BranchPRInfo | null>();
  const stale: string[] = [];
  for (const branch of branches) {
    const fresh = getListedPR(prs.path, branch);
    if (fresh !== undefined) {
      served.set(branch, fresh);
      continue;
    }
    served.set(branch, getLastKnownPR(prs.path, branch) ?? null);
    stale.push(branch);
  }
  const notify = graphPRChangeNotifier(audience);
  schedulePRLookups({
    projectPath: prs.path,
    branches: stale,
    ghEnv: prs.ghEnv,
    onUpdate: (branch, next) => {
      if (!samePR(served.get(branch) ?? null, next)) notify();
    },
  });
  return served;
}

function withPullRequests(
  entries: GitGraphLogEntry[],
  prByBranch: Map<string, GraphRefPullRequest>,
): GitGraphLogEntry[] {
  return entries.map((entry) => ({
    ...entry,
    refs: entry.refs.map((ref) => {
      const branch = branchNameForGraphPRLookup(ref);
      const pullRequest = branch ? prByBranch.get(branch) : undefined;
      return pullRequest ? { ...ref, pullRequest } : ref;
    }),
  }));
}

/** Annotate branch refs with their PR from the PR cache, never waiting on GitHub. */
async function enrichGraphRefsWithPullRequests(
  c: Context<HonoEnv>,
  entries: GitGraphLogEntry[],
  attrs: TelemetryAttributes,
  prs: GraphPRSource,
  audience: GraphPRAudience,
): Promise<GitGraphLogEntry[]> {
  const branches = graphBranches(entries);
  if (branches.size === 0) return entries;

  const span = requestSpan(c, 'github.graph_log_pr_cache_lookup', {
    ...attrs,
    branchCount: branches.size,
  });

  try {
    const prByBranch = new Map<string, GraphRefPullRequest>();
    for (const [branch, pr] of servedPRsForBranches(prs, branches, audience)) {
      if (pr) prByBranch.set(branch, toGraphRefPullRequest(pr));
    }
    span.end('ok');
    return prByBranch.size === 0 ? entries : withPullRequests(entries, prByBranch);
  } catch (error) {
    span.end('error', String(error));
    log.warn('graph-log PR lookup failed; returning refs without PR metadata', {
      namespace: 'git-log-route',
      error: String(error),
      ...attrs,
    });
    return entries;
  }
}

/**
 * `all` alone, so an invalid value of another parameter does not change it. A
 * missing or unknown value is not an error: the graph shows all.
 */
const allQuerySchema = z.object({ all: queryBoolean });

const readAll = (c: Context<HonoEnv>): boolean =>
  parseQuery(c, allQuerySchema)
    .map((query) => query.all)
    .unwrapOr(true);

const graphLogFilterSchema = z.object({ hideMerged: queryBoolean.default(false) });

/**
 * `focus=<branch>` shows one branch as the trunk: its own commits and the
 * branches merged into it, without the history of `focusBase` (the default
 * branch when omitted; `focusBase=` with no value hides nothing), plus with
 * `focusPending=true` the branches forked from it and not merged back yet.
 */
const graphFocusQuerySchema = z.object({
  focus: z.string().max(255).optional(),
  focusBase: z.string().max(255).optional(),
  focusPending: queryBoolean.default(false),
});

/**
 * `refs=local|remote|both` (default both) picks the local branches, the
 * remote-tracking ones, or both; `remotes=<a>,<b>` limits the remote-tracking
 * branches to those remotes (every remote when omitted).
 */
const graphRefsQuerySchema = z.object({
  refs: z.enum(['local', 'remote', 'both']).default('both'),
  remotes: z.string().max(1000).optional(),
});

/** The ref selection the query asks for; undefined for every ref (the default). */
export function graphRefSelectionOf(query: {
  refs: 'local' | 'remote' | 'both';
  remotes?: string;
}): GraphRefSelection | undefined {
  const named = (query.remotes ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name && isSafeRemoteName(name));
  const remotes = named.length > 0 ? named : 'all';
  if (query.refs === 'both' && remotes === 'all') return undefined;
  return { local: query.refs !== 'remote', remotes: query.refs === 'local' ? [] : remotes };
}

/** The focus the query asks for, resolved against the checkout; null when none is asked. */
async function graphFocusOf(
  c: Context<HonoEnv>,
  cwd: string,
): Promise<Result<GraphFocus | null, DomainError>> {
  const query = parseQuery(c, graphFocusQuerySchema);
  if (query.isErr()) return err(query.error);
  const { focus, focusBase, focusPending } = query.value;
  if (!focus) return ok(null);
  let base: string | null = focusBase ?? null;
  if (focusBase === undefined) {
    const defaultBranch = await getDefaultBranch(cwd);
    base = defaultBranch.isOk() ? defaultBranch.value : null;
  }
  return resolveGraphFocus(cwd, {
    branch: focus,
    base: base || null,
    includePending: focusPending,
  });
}

/** The branch a full ref name tracks: `refs/heads/x` → `x`, `refs/remotes/origin/x` → `x`. */
function branchOfFullRef(ref: string): string | null {
  if (ref.startsWith('refs/heads/')) return ref.slice('refs/heads/'.length);
  const remote = /^refs\/remotes\/[^/]+\/(.+)$/.exec(ref);
  return remote ? remote[1] : null;
}

const isMergedPR = (pr: BranchPRInfo | null | undefined): boolean => pr?.prState === 'MERGED';

/**
 * The refs to leave out of the graph when merged branches are hidden:
 * - every ref of a branch whose PR is merged (a squash merge never joins the
 *   base branch, so git alone would keep drawing it as an open lane);
 * - a branch with no PR of its own that points at the same commit as a hidden
 *   ref, e.g. a local branch the issue factory left at the commit it pushed
 *   under another name.
 * `prOf` answers `undefined` for a branch not looked up yet; such a branch
 * stays visible. The base branch is never hidden.
 */
export function refsToHide(
  refs: readonly BranchRefTip[],
  prOf: (branch: string) => BranchPRInfo | null | undefined,
  baseBranch: string | null,
): string[] {
  const hidden = new Set<string>();
  const hiddenTips = new Set<string>();
  for (const { ref, tip } of refs) {
    const branch = branchOfFullRef(ref);
    if (branch === null || branch === baseBranch || !isMergedPR(prOf(branch))) continue;
    hidden.add(ref);
    hiddenTips.add(tip);
  }
  for (const { ref, tip } of refs) {
    const branch = branchOfFullRef(ref);
    if (branch === null || branch === baseBranch || !hiddenTips.has(tip)) continue;
    if (prOf(branch) === null) hidden.add(ref);
  }
  return refs.flatMap(({ ref }) => (hidden.has(ref) ? [ref] : []));
}

/**
 * How long a graph that hides merged branches waits for PR answers it has never
 * had. Batched lookups answer in well under a second; the listing of a large
 * repository takes 2-5 s, and waiting longer for it only delayed the graph.
 */
const COLD_PR_WAIT_MS = 1_500;

/** Resolves when `promise` settles or after `ms`, whichever comes first. */
function waitAtMost(promise: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)));
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** The last answer for a branch, also one too old for a badge or from before a restart. */
function answeredPR(projectPath: string, branch: string): BranchPRInfo | null | undefined {
  const shown = getLastKnownPR(projectPath, branch);
  return shown === undefined ? getRememberedPR(projectPath, branch) : shown;
}

/** What is known of each branch's PR, and the branches to look up: with an old answer, or none. */
function knownPRs(projectPath: string, refs: readonly BranchRefTip[]) {
  const served = new Map<string, BranchPRInfo | null | undefined>();
  const neverAnswered: string[] = [];
  const stale: string[] = [];
  for (const { ref } of refs) {
    const branch = branchOfFullRef(ref);
    if (branch === null || served.has(branch)) continue;
    const last = answeredPR(projectPath, branch);
    served.set(branch, last);
    if (getListedPR(projectPath, branch) !== undefined) continue;
    (last === undefined ? neverAnswered : stale).push(branch);
  }
  return { served, neverAnswered, stale };
}

/** Whether a new answer changes which branches {@link refsToHide} leaves out. */
function hidingChanged(
  before: BranchPRInfo | null | undefined,
  next: BranchPRInfo | null,
  hidden: boolean,
): boolean {
  if (isMergedPR(next) !== isMergedPR(before)) return true;
  // It was hidden with another branch, for having no pull request of its own.
  return hidden && before === null && next !== null;
}

/**
 * Refs to leave out of the graph when the user hides merged branches. Uses the
 * last known PR of each branch (like the PR badges), so a merged branch stays
 * hidden after its cache entry expires. Every branch without a fresh answer is
 * looked up in the background, hidden ones included (they are not in the graph,
 * so the badge enrichment never sees them). Branches that never had an answer
 * are waited for up to {@link COLD_PR_WAIT_MS}, so a cold cache does not first
 * draw every merged branch; one answered before, however long ago and also before
 * a restart, is not. When a later lookup changes whether a branch counts as
 * merged, the client is told to reload the graph.
 */
async function mergedBranchRefs(
  c: Context<HonoEnv>,
  cwd: string,
  prs: GraphPRSource,
  audience: GraphPRAudience,
): Promise<string[]> {
  const query = parseQuery(c, graphLogFilterSchema);
  if (query.isErr() || !query.value.hideMerged) return [];
  const [refs, baseBranch] = await Promise.all([listBranchRefs(cwd), getDefaultBranch(cwd)]);
  if (refs.isErr()) return [];
  const { served, neverAnswered, stale } = knownPRs(prs.path, refs.value);
  // Until the answer is sent, a lookup that lands is read back below instead
  // of asking the client to reload.
  let answered = false;
  const hiddenBranches = new Set<string | null>();
  const notify = graphPRChangeNotifier(audience);
  const lookUp = (branches: string[]) =>
    schedulePRLookups({
      projectPath: prs.path,
      branches,
      ghEnv: prs.ghEnv,
      onUpdate: (branch, next) => {
        if (answered && hidingChanged(served.get(branch), next, hiddenBranches.has(branch)))
          notify();
      },
    });
  // Apart, so that the many branches answered before (all of them, after a
  // restart) do not hold up the few that were not, e.g. with a listing.
  const firstAnswers = lookUp(neverAnswered);
  void lookUp(stale);
  // A branch never looked up (a cold cache) would show as unmerged and then
  // disappear on the reload; wait a little for its answer.
  if (neverAnswered.length > 0) {
    await waitAtMost(firstAnswers, COLD_PR_WAIT_MS);
    for (const branch of served.keys()) served.set(branch, answeredPR(prs.path, branch));
  }
  answered = true;
  const hidden = refsToHide(
    refs.value,
    (branch) => served.get(branch),
    baseBranch.isOk() ? baseBranch.value : null,
  );
  for (const ref of hidden) hiddenBranches.add(branchOfFullRef(ref));
  return hidden;
}

// ─── Log and graph-log, shared by the project and thread routes ───────────

type LogIds = { projectId: string } | { threadId: string };

const githubEnvOf = (identity: { githubToken?: string } | undefined) =>
  identity?.githubToken ? { GH_TOKEN: identity.githubToken } : undefined;

/**
 * Where the graph of `cwd` asks for its pull requests: in the project's own
 * checkout, never in a thread's worktree. The answers are kept per path, so
 * each thread opened asked GitHub about every branch of the repository again.
 */
async function graphPRSource(
  c: Context<HonoEnv>,
  cwd: string,
  ghEnv: Record<string, string> | undefined,
  { projectId, userId }: GraphPRAudience,
): Promise<GraphPRSource> {
  const root = await requireProjectCwd(projectId, userId, c.get('organizationId'));
  return { path: root.isOk() ? root.value : cwd, ghEnv };
}

/** Which commits the graph walks for this request: its focus, or the branch scope. */
async function graphWalkOf(
  c: Context<HonoEnv>,
  cwd: string,
  focus: GraphFocus | null,
  prs: GraphPRSource,
  audience: GraphPRAudience,
) {
  // A focus that hides a base ends its line on the commit it starts from.
  if (focus) return { revisions: focus.revisions, ...(focus.baseRef ? { boundary: true } : null) };
  // Graph view defaults to all refs so divergent branches show; opt out with all=false.
  const all = readAll(c);
  const refsQuery = parseQuery(c, graphRefsQuerySchema);
  const refs = refsQuery.isOk() ? graphRefSelectionOf(refsQuery.value) : undefined;
  return { all, refs, excludeRefs: await mergedBranchRefs(c, cwd, prs, audience) };
}

/**
 * Every author of the commits the graph walks (same scope and focus query as
 * graph-log), in one pass, so the author picker does not page the history in.
 */
async function answerGraphAuthors(
  c: Context<HonoEnv>,
  cwd: string,
  ids: LogIds,
  prs: GraphPRSource,
  audience: GraphPRAudience,
): Promise<Response> {
  const focus = await graphFocusOf(c, cwd);
  if (focus.isErr()) return resultToResponse(c, focus);
  const walk = await graphWalkOf(c, cwd, focus.value, prs, audience);
  const result = await traced(c, 'git.graph_authors', ids, () => getGraphAuthors(cwd, walk));
  return resultToResponse(
    c,
    result.map((authors) => ({ authors })),
  );
}

/**
 * Keeps the reader's graph live: from now on they are told when a ref of the
 * repository moves. Not for a steer sharee, whose reads end with the share.
 * False when they will not be told, so their graph has to ask.
 */
async function followRepository(c: Context<HonoEnv>, audience: GraphPRAudience): Promise<boolean> {
  if (steerFromContext(c).shareLevel) return false;
  const { projectId, userId } = audience;
  const root = await requireProjectCwd(projectId, userId, c.get('organizationId'));
  return root.isOk() && (await watchHistory(projectId, root.value, userId));
}

/** The topology-aware log of `cwd`, its branch refs annotated with their cached PRs. */
async function answerGraphLog(
  c: Context<HonoEnv>,
  cwd: string,
  ids: LogIds,
  prs: GraphPRSource,
  audience: GraphPRAudience,
): Promise<Response> {
  const { limit, skip } = parseLogPaging(c);
  // Only the first page says it: a later one keeps what that said.
  const followed = skip === 0 ? await followRepository(c, audience) : undefined;
  const focus = await graphFocusOf(c, cwd);
  if (focus.isErr()) return resultToResponse(c, focus);
  const walk = await graphWalkOf(c, cwd, focus.value, prs, audience);
  const [result, unpushedSet, unpulledSet, remotes] = await Promise.all([
    traced(c, 'git.graph_log', ids, () => getGraphLog(cwd, { limit: limit + 1, skip, ...walk })),
    fetchUnpushedSpanned(c, cwd, ids),
    fetchUnpulledSpanned(c, cwd, ids),
    // The repository's remotes, for the graph's remote filter.
    listRemotes(cwd),
  ]);
  if (result.isErr()) return respondWithLog(c, result, unpushedSet, unpulledSet, limit);
  // Boundary commits come after the last page's commits and are not paged.
  const walked = result.value.filter((entry) => !entry.boundary);
  const payload = buildLogPayload(walked, unpushedSet, unpulledSet, limit);
  if (!payload.hasMore) payload.entries.push(...result.value.filter((entry) => entry.boundary));
  const entries = await enrichGraphRefsWithPullRequests(c, payload.entries, ids, prs, audience);
  const focusInfo = focus.value
    ? { tip: focus.value.tip, ref: focus.value.ref, baseRef: focus.value.baseRef }
    : null;
  return c.json({
    ...payload,
    entries,
    focus: focusInfo,
    followed,
    remotes: remotes.isOk() ? remotes.value : [],
  });
}

/** The thread whose history the caller (or a steer sharee) reads, with a checked-out work tree. */
async function readableThread(c: Context<HonoEnv>, threadId: string, userId: string, cwd: string) {
  const thread = await requireThread(threadId, userId, steerFromContext(c));
  if (thread.isErr()) return thread;
  return (await requireGitWorkingTree(cwd)).map(() => thread.value);
}

/** Runs `handler` on the route's thread when its history is readable (steer sharees included). */
function withReadableThread(
  c: Context<HonoEnv>,
  handler: (target: ThreadGitTarget, thread: RuntimeThreadRecord) => Response | Promise<Response>,
): Promise<Response> {
  return withThreadCheckout(
    c,
    async (target) => {
      const thread = await readableThread(c, target.threadId, target.userId, target.cwd);
      if (thread.isErr()) return resultToResponse(c, thread);
      return handler(target, thread.value);
    },
    { steerable: true },
  );
}

// ─── Project-scoped routes ──────────────────────────────

// GET /api/git/project/:projectId/graph-log — topology-aware log (parents + refs)
logRoutes.get('/project/:projectId/graph-log', (c) =>
  withProjectCheckout(c, async ({ projectId, userId, cwd }) => {
    const workTreeResult = await requireGitWorkingTree(cwd);
    if (workTreeResult.isErr()) return resultToResponse(c, workTreeResult);
    const ghEnv = githubEnvOf(await resolveIdentity(userId, projectId));
    return answerGraphLog(
      c,
      cwd,
      { projectId },
      { path: cwd, ghEnv },
      { userId, projectId, threadId: '' },
    );
  }),
);

// GET /api/git/project/:projectId/graph-authors — authors of the graph's commits
logRoutes.get('/project/:projectId/graph-authors', (c) =>
  withProjectCheckout(c, async ({ projectId, userId, cwd }) => {
    const workTreeResult = await requireGitWorkingTree(cwd);
    if (workTreeResult.isErr()) return resultToResponse(c, workTreeResult);
    const ghEnv = githubEnvOf(await resolveIdentity(userId, projectId));
    return answerGraphAuthors(
      c,
      cwd,
      { projectId },
      { path: cwd, ghEnv },
      { userId, projectId, threadId: '' },
    );
  }),
);

// ─── Thread-scoped routes (on the steer allow-list) ─────

// GET /api/git/:threadId/graph-log — topology-aware log (parents + refs)
logRoutes.get('/:threadId/graph-log', (c) =>
  withReadableThread(c, async ({ threadId, userId, cwd }, thread) => {
    const ghEnv = githubEnvOf(await resolveThreadIdentity(userId, threadId));
    const audience = { userId, projectId: thread.projectId, threadId };
    const prs = await graphPRSource(c, cwd, ghEnv, audience);
    return answerGraphLog(c, cwd, { threadId }, prs, audience);
  }),
);

// GET /api/git/:threadId/graph-authors — authors of the graph's commits. Not on
// the server's steer allow-list: a sharee's picker falls back to loaded commits.
logRoutes.get('/:threadId/graph-authors', (c) =>
  withReadableThread(c, async ({ threadId, userId, cwd }, thread) => {
    const ghEnv = githubEnvOf(await resolveThreadIdentity(userId, threadId));
    const audience = { userId, projectId: thread.projectId, threadId };
    const prs = await graphPRSource(c, cwd, ghEnv, audience);
    return answerGraphAuthors(c, cwd, { threadId }, prs, audience);
  }),
);

// ─── Commit reads, the same on a project and on a thread checkout ───────────

const commitHash = (c: Context<HonoEnv>) => c.req.param('hash') ?? '';

// GET /api/git/(project/:projectId | :threadId)/reflog-events — local rebase operation markers
onBothCheckouts(
  logRoutes,
  'GET',
  '/reflog-events',
  async (c, { cwd, ids }) => {
    const result = await traced(c, 'git.reflog_events', ids, () => getRebaseReflogEvents(cwd));
    if (result.isErr()) return resultToResponse(c, result);
    return c.json({ events: result.value });
  },
  { steerable: true },
);

// GET /api/git/(project/:projectId | :threadId)/branch-uncommitted-stats[?branch=a&branch=b]
// — for each branch checked out in a worktree of the repository (from `git
// worktree list`), the uncommitted lines of that worktree, for the graph's
// branch chips. `branch` optionally limits the answer to those branches.
// Not on the server's steer allow-list: a sharee's graph shows no stats.
onBothCheckouts(logRoutes, 'GET', '/branch-uncommitted-stats', async (c, { cwd, ids, userId }) => {
  const branches = (c.req.queries('branch') ?? []).filter(Boolean);
  const result = await traced(
    c,
    'git.branch_uncommitted_stats',
    { ...ids, branches: branches.length },
    // May serve the last stats of a checkout while it is scanned again.
    () =>
      getBranchUncommittedStats(cwd, branches, {
        onChanged: notifyUncommittedStatsChanged(userId, ids),
      }),
  );
  if (result.isErr()) return resultToResponse(c, result);
  return c.json({ stats: result.value });
});

// GET /api/git/(project/:projectId | :threadId)/commit/:hash/files
onBothCheckouts(
  logRoutes,
  'GET',
  '/commit/:hash/files',
  async (c, { cwd, ids }) => {
    const hash = commitHash(c);
    const result = await traced(c, 'git.commit_files', { ...ids, hash }, () =>
      getCommitFiles(cwd, hash),
    );
    if (result.isErr()) return resultToResponse(c, result);
    return c.json({ files: result.value });
  },
  { steerable: true },
);

// GET /api/git/(project/:projectId | :threadId)/commit/:hash/diff
onBothCheckouts(
  logRoutes,
  'GET',
  '/commit/:hash/diff',
  (c, { cwd, ids }) => {
    const hash = commitHash(c);
    return answerPathDiff(c, 'git.commit_diff', { ...ids, hash }, (filePath) =>
      getCommitFileDiff(cwd, hash, filePath),
    );
  },
  { steerable: true },
);

// GET /api/git/(project/:projectId | :threadId)/commit/:hash/body
onBothCheckouts(
  logRoutes,
  'GET',
  '/commit/:hash/body',
  async (c, { cwd, ids }) => {
    const hash = commitHash(c);
    const result = await traced(c, 'git.commit_body', { ...ids, hash }, () =>
      getCommitBody(cwd, hash),
    );
    if (result.isErr()) return resultToResponse(c, result);
    return c.json({ body: result.value });
  },
  { steerable: true },
);
