import { createHash } from 'node:crypto';

import { execute, getRemoteUrl } from '@funny/core/git';
import { githubGateway, type ReadPolicy } from '@funny/core/github-api';
import type { GitHubIssue, PRIssueComment, PRReactionSummary } from '@funny/shared';
import type { JsonValue } from '@funny/shared/json-validation';
import type { Context } from 'hono';

import { parseGithubOwnerRepo } from '../../lib/github-remote.js';
import { isPlainObject, isString } from '../../lib/value-guards.js';
import { getServices } from '../../services/service-registry.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { requireProject } from '../../utils/route-helpers.js';
import './gateway-telemetry.js';
import { positiveIntParam } from './query.js';

export const DEVICE_CODE_URL = 'https://github.com/login/device/code';
export const ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token';

export { parseGithubOwnerRepo };

export function getClientId(): string | null {
  return process.env.GITHUB_CLIENT_ID || null;
}

/** An answer younger than this is served again without asking GitHub. */
export const FRESH_TTL_MS = 12_000;

/**
 * How the runner's routes read GitHub: they feed panels that poll, so a short
 * fresh window absorbs the burst of one screen (`pr-detail` asks 3-4 things at
 * once), a "not found" is kept as long, and the last answer is shown while
 * GitHub is unreachable or the token is rate limited.
 */
const PANEL_READ: ReadPolicy = {
  freshMs: FRESH_TTL_MS,
  negativeMs: FRESH_TTL_MS,
  serveStale: true,
};

/** What a GitHub request may set: the body is JSON text. */
export interface GithubRequestInit {
  method?: string;
  headers?: HeadersInit;
  body?: string;
  redirect?: RequestRedirect;
  /** A POST that only reads (a GraphQL query): it waits out a rate limit like a GET. */
  reads?: boolean;
}

/**
 * A request to GitHub's API through the process's gateway
 * (`@funny/core/github-api`), which shares concurrent reads, keeps answers,
 * confirms them with their ETag and waits out a rate limit; `read` changes how
 * long a GET's answer is kept. `token: null` asks anonymously. Callers get a
 * normal {@link Response} whatever answered it, and a rejection when GitHub
 * gave no answer.
 */
export async function githubApiFetch(
  path: string,
  token: string | null,
  init?: GithubRequestInit,
  read?: Partial<ReadPolicy>,
): Promise<Response> {
  const result = await githubGateway.request({
    method: init?.method,
    path,
    authorization: token ? `Bearer ${token}` : null,
    headers: Object.fromEntries(new Headers(init?.headers)),
    body: init?.body,
    redirect: init?.redirect,
    reads: init?.reads,
    read: { ...PANEL_READ, ...read },
  });
  if (result.isErr()) throw new Error(result.error.message);
  return result.value;
}

/**
 * A GraphQL variable as sent in the JSON request body. `undefined` drops the
 * variable from the body, which GraphQL reads as "not provided".
 */
type GraphQLVariableValue = string | number | boolean | null | undefined | readonly string[];

const MAX_GRAPHQL_CACHE_ENTRIES = 128;
const graphqlCache = new Map<string, { data: JsonValue | undefined; expiresAt: number }>();
const graphqlInFlight = new Map<string, Promise<JsonValue | undefined>>();
let lastGatewayEpoch = githubGateway.resetEpoch();

function syncGraphQLCacheEpoch(): void {
  const epoch = githubGateway.resetEpoch();
  if (epoch !== lastGatewayEpoch) {
    lastGatewayEpoch = epoch;
    graphqlCache.clear();
    graphqlInFlight.clear();
  }
}

function graphqlCacheKey(
  token: string,
  query: string,
  variables: Record<string, GraphQLVariableValue>,
): string {
  const tokenHash = createHash('sha256').update(token).digest('hex').slice(0, 16);
  return `${tokenHash}:${query}:${JSON.stringify(variables)}`;
}

function pruneGraphQLCache(now: number): void {
  for (const [key, entry] of graphqlCache) {
    if (entry.expiresAt <= now) graphqlCache.delete(key);
  }
  while (graphqlCache.size >= MAX_GRAPHQL_CACHE_ENTRIES) {
    const oldest = graphqlCache.keys().next().value;
    if (oldest === undefined) break;
    graphqlCache.delete(oldest);
  }
}

/** Run a GitHub GraphQL query. Returns parsed `data` or throws. */
export async function githubGraphQL<T = any>(
  query: string,
  variables: Record<string, GraphQLVariableValue>,
  token: string,
): Promise<T> {
  syncGraphQLCacheEpoch();
  const isRead = !/^\s*mutation\b/.test(query);
  let data: JsonValue | undefined;
  if (!isRead) {
    // A mutation can change subsequent query answers (e.g. merge queue dequeue).
    graphqlCache.clear();
    data = await executeGraphQL(query, variables, token, false);
  } else {
    const now = Date.now();
    const key = graphqlCacheKey(token, query, variables);
    const cached = graphqlCache.get(key);
    if (cached && cached.expiresAt > now) {
      data = cached.data;
    } else {
      const inFlight = graphqlInFlight.get(key);
      if (inFlight) {
        data = await inFlight;
      } else {
        const task = executeGraphQL(query, variables, token, true)
          .then((fresh) => {
            pruneGraphQLCache(Date.now());
            graphqlCache.set(key, { data: fresh, expiresAt: Date.now() + FRESH_TTL_MS });
            return fresh;
          })
          .finally(() => {
            if (graphqlInFlight.get(key) === task) graphqlInFlight.delete(key);
          });
        graphqlInFlight.set(key, task);
        data = await task;
      }
    }
  }
  // SAFETY: without errors GitHub returns `data` matching the caller's query
  // selection; cached entries are keyed by exact query + variables + token.
  return data as T;
}

async function executeGraphQL(
  query: string,
  variables: Record<string, GraphQLVariableValue>,
  token: string,
  reads: boolean,
): Promise<JsonValue | undefined> {
  const res = await githubApiFetch('/graphql', token, {
    method: 'POST',
    body: JSON.stringify({ query, variables }),
    reads,
  });
  if (!res.ok) throw new Error(`GitHub GraphQL error: ${res.status}`);
  // SAFETY: a GraphQL response carries `data` and/or `errors`; the caller's
  // query decides the shape of `data`, which is not validated here.
  const body = (await res.json()) as { data?: JsonValue; errors?: Array<{ message: string }> };
  if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join('; '));
  return body.data && withBotLogins(body.data);
}

/**
 * GraphQL names a GitHub App `funny`, where REST names it `funny[bot]`. Gives
 * every bot in an answer its REST login, so a login means one account wherever
 * it came from (`funny` alone is another user's profile, or none). A query
 * says which actors are bots by asking `__typename` beside `login`.
 */
export function withBotLogins(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(withBotLogins);
  if (!isPlainObject(value)) return value;
  const node = Object.fromEntries(
    Object.entries(value).map(([key, child]): [string, JsonValue] => [key, withBotLogins(child)]),
  );
  const { login, __typename: type } = node;
  if (type !== 'Bot' || !isString(login) || login.endsWith('[bot]')) return node;
  return { ...node, login: `${login}[bot]` };
}

/**
 * Fetch repository issues via the GitHub Search API.
 *
 * The plain `/repos/{owner}/{repo}/issues` endpoint mixes issues and pull
 * requests in one stream. Filtering PRs out client-side breaks pagination: on
 * a repo with many recent PRs, an entire 30-item page can be all PRs, leaving
 * zero issues even though closed/open issues exist further down. The Search
 * API lets us request `type:issue` so PRs never enter the result set.
 *
 * Returns `null` if the GitHub request fails.
 */
export async function fetchRepoIssues(
  owner: string,
  repo: string,
  opts: {
    state: string;
    page: number;
    perPage: number;
    token: string | null;
    /**
     * A full advanced-search query (the Issues panel's filters) and its sort.
     * It replaces the `repo + type:issue + state` query built here.
     */
    search?: { query: string; sort: string; order: string };
  },
): Promise<{ issues: GitHubIssue[]; hasMore: boolean } | null> {
  const { state, page, perPage, token, search } = opts;
  // `state` accepts open|closed|all — only constrain the query when it is a
  // concrete state, mirroring the GitHub Search qualifier syntax.
  const stateQualifier = state === 'open' || state === 'closed' ? ` state:${state}` : '';
  const q = encodeURIComponent(
    search?.query ?? `repo:${owner}/${repo} type:issue${stateQualifier}`,
  );
  const sortParams = search
    ? `sort=${search.sort}&order=${search.order}&advanced_search=true`
    : 'sort=created&order=desc';
  const apiPath = `/search/issues?q=${q}&${sortParams}&page=${page}&per_page=${perPage}`;

  const res = await githubApiFetch(apiPath, token);
  if (!res.ok) return null;

  // SAFETY: the shape of GitHub's issue search response. Not validated: a
  // missing `items` becomes [] and a missing `total_count` becomes 0 below.
  const body = (await res.json()) as { total_count: number; items: GitHubIssue[] };
  const items = Array.isArray(body.items) ? body.items : [];
  // Defensive: type:issue should already exclude PRs, but keep the guard.
  const issues = items.filter((i) => !i.pull_request);
  const hasMore = page * perPage < (body.total_count ?? 0);
  return { issues, hasMore };
}

function emptyReactions(): PRReactionSummary {
  return {
    total: 0,
    plus1: 0,
    minus1: 0,
    laugh: 0,
    hooray: 0,
    confused: 0,
    heart: 0,
    rocket: 0,
    eyes: 0,
  };
}

export function mapReactions(raw: any): PRReactionSummary {
  if (!raw) return emptyReactions();
  return {
    total: raw.total_count ?? 0,
    plus1: raw['+1'] ?? 0,
    minus1: raw['-1'] ?? 0,
    laugh: raw.laugh ?? 0,
    hooray: raw.hooray ?? 0,
    confused: raw.confused ?? 0,
    heart: raw.heart ?? 0,
    rocket: raw.rocket ?? 0,
    eyes: raw.eyes ?? 0,
  };
}

/** Map a REST issue comment (`/issues/:n/comments`) — PRs and issues share them. */
export function mapIssueComment(cm: any): PRIssueComment {
  return {
    id: cm.id,
    author: cm.user?.login ?? '',
    author_avatar_url: cm.user?.avatar_url ?? '',
    author_association: cm.author_association ?? '',
    body: cm.body ?? '',
    created_at: cm.created_at ?? '',
    updated_at: cm.updated_at ?? '',
    html_url: cm.html_url ?? '',
    reactions: mapReactions(cm.reactions),
  };
}

/** A JSON request body for the GitHub REST API. */
type GithubJsonBody = { [key: string]: JsonValue };

/** Send a JSON body to the GitHub REST API (POST / PATCH / PUT / DELETE). */
export function sendGithubJson(
  path: string,
  token: string,
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  payload: GithubJsonBody,
): Promise<Response> {
  return githubApiFetch(path, token, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

/** REST path of a PR comment: a conversation (`issue`) or a review (`review`) comment. */
export function githubCommentPath(
  repo: { owner: string; repo: string },
  kind: 'issue' | 'review',
  commentId: number,
): string {
  const scope = kind === 'issue' ? 'issues' : 'pulls';
  return `/repos/${repo.owner}/${repo.repo}/${scope}/comments/${commentId}`;
}

/** 502 carrying GitHub's status and response text, for a failed write. */
export async function githubErrorWithBody(c: Context<HonoEnv>, res: Response) {
  const text = await res.text();
  return c.json({ error: `GitHub API error: ${res.status} ${text}` }, 502);
}

/**
 * Every item of a paginated GitHub list (`path` without paging params),
 * 100 per page, or the status of the first page that failed.
 */
export async function fetchAllPages(
  path: string,
  token: string,
  /** The array's field when the page is an object (`jobs` for a run's jobs). */
  field?: string,
): Promise<{ ok: true; items: any[] } | { ok: false; status: number }> {
  const items: any[] = [];
  const separator = path.includes('?') ? '&' : '?';
  for (let page = 1; ; page++) {
    const res = await githubApiFetch(`${path}${separator}per_page=100&page=${page}`, token);
    if (!res.ok) return { ok: false, status: res.status };
    const body = await res.json();
    const data: any[] = (field ? body?.[field] : body) ?? [];
    items.push(...data);
    if (data.length < 100) return { ok: true, items };
  }
}

/** One issue's (or PR's) conversation comments, oldest first, up to 100. */
export function fetchIssueComments(
  repo: { owner: string; repo: string; token: string },
  issueNumber: number,
): Promise<Response> {
  return githubApiFetch(
    `/repos/${repo.owner}/${repo.repo}/issues/${issueNumber}/comments?per_page=100&sort=created&direction=asc`,
    repo.token,
  );
}

/** One issue of the repository (`/repos/:owner/:repo/issues/:n`; a PR number answers a PR). */
export function fetchIssue(
  repo: { owner: string; repo: string; token: string },
  issueNumber: number,
  read?: Partial<ReadPolicy>,
): Promise<Response> {
  return githubApiFetch(
    `/repos/${repo.owner}/${repo.repo}/issues/${issueNumber}`,
    repo.token,
    undefined,
    read,
  );
}

/**
 * Load a project the caller may access — owner, collaborator (with their own
 * checkout path), or org member; the same rule the git routes apply through
 * `requireProject`. Every failure yields `null` so callers answer 404 and a
 * foreign project id is indistinguishable from a missing one.
 */
export async function requireAccessibleProject(
  projectId: string,
  userId: string | undefined,
  organizationId?: string | null,
) {
  if (!userId) return null;
  const result = await requireProject(projectId, userId, organizationId);
  return result.isOk() ? result.value : null;
}

/** Resolve a GitHub project context: parse remote, token, owner/repo. */
async function resolveGithubProjectContext(
  projectId: string,
  userId: string,
  organizationId: string | null,
): Promise<
  | { ok: true; owner: string; repo: string; token: string }
  | { ok: false; status: 400 | 401 | 404; error: string }
> {
  const project = await requireAccessibleProject(projectId, userId, organizationId);
  if (!project) return { ok: false, status: 404, error: 'Project not found' };
  const remoteResult = await getRemoteUrl(project.path);
  if (remoteResult.isErr() || !remoteResult.value) {
    return { ok: false, status: 400, error: 'Could not determine remote URL' };
  }
  const parsed = parseGithubOwnerRepo(remoteResult.value);
  if (!parsed) return { ok: false, status: 400, error: 'Not a GitHub project' };
  const resolved = await resolveGithubToken(userId);
  if (!resolved) return { ok: false, status: 401, error: 'No GitHub token available' };
  return { ok: true, owner: parsed.owner, repo: parsed.repo, token: resolved.token };
}

/** The GitHub repository a project points at, with the caller's token for it. */
export interface GithubRepoAccess {
  owner: string;
  repo: string;
  token: string;
}

/**
 * The caller's GitHub access for a project, or the error response the route
 * returns as is (404 project not visible, 400 no GitHub remote, 401 no token).
 */
export async function githubRepoFor(
  c: Context<HonoEnv>,
  projectId: string,
): Promise<GithubRepoAccess | Response> {
  const ctx = await resolveGithubProjectContext(
    projectId,
    c.get('userId'),
    c.get('organizationId'),
  );
  if (!ctx.ok) return c.json({ error: ctx.error }, ctx.status);
  return { owner: ctx.owner, repo: ctx.repo, token: ctx.token };
}

/**
 * `githubRepoFor` for a PR route whose query carries `projectId` and
 * `prNumber`: 400 when either is missing, then the same answers.
 */
export async function githubPrFor(
  c: Context<HonoEnv>,
): Promise<(GithubRepoAccess & { prNumber: number }) | Response> {
  const projectId = c.req.query('projectId');
  const prNumber = positiveIntParam(c, 'prNumber');
  if (!projectId || !prNumber) {
    return c.json({ error: 'projectId and prNumber are required' }, 400);
  }
  const access = await githubRepoFor(c, projectId);
  return access instanceof Response ? access : { ...access, prNumber };
}

export interface ResolvedToken {
  token: string;
  source: 'profile' | 'cli';
}

/**
 * Resolve a GitHub token for the given user.
 *
 * 1. Check the user's profile in the database (encrypted provider key).
 * 2. Fall back to the local `gh auth token` CLI command.
 *
 * The CLI token is NOT persisted — it is resolved fresh each time.
 */
/** The caller's GitHub token, or the 401 saying they have not connected GitHub. */
export async function requireGithubToken(c: Context<HonoEnv>): Promise<string | Response> {
  const resolved = await resolveGithubToken(c.get('userId'));
  return resolved ? resolved.token : c.json({ error: 'Not connected to GitHub' }, 401);
}

export async function resolveGithubToken(userId: string): Promise<ResolvedToken | null> {
  const profileToken = await getServices().profile.getGithubToken(userId);
  if (profileToken) {
    return { token: profileToken, source: 'profile' };
  }

  try {
    const result = await execute('gh', ['auth', 'token'], {
      timeout: 5_000,
      reject: false,
      skipPool: true,
    });
    const cliToken = result.stdout.trim();
    if (result.exitCode === 0 && cliToken) {
      return { token: cliToken, source: 'cli' };
    }
  } catch {
    // gh not installed or other error — ignore
  }

  return null;
}
