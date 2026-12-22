/**
 * GitHub CLI wrappers for PR review operations.
 *
 * Uses `gh` CLI via `execute()` from process.ts.
 * Returns ResultAsync<T, DomainError> per codebase convention.
 */

import { processError, internal, type DomainError } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { execute, LARGE_OUTPUT_BYTES, ProcessExecutionError } from './process.js';

// ── Types ────────────────────────────────────────────────────

export interface PRInfo {
  number: number;
  title: string;
  body: string;
  author: string;
  headBranch: string;
  baseBranch: string;
  additions: number;
  deletions: number;
  changedFiles: number;
}

export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

export interface BranchPRInfo {
  prNumber: number;
  prUrl: string;
  prState: 'OPEN' | 'MERGED' | 'CLOSED';
  /** The pull request's last commit: what was merged, when it is. */
  headSha?: string;
  baseBranch?: string;
}

/** A branch name without its `owner:` prefix: what GitHub calls the head ref. */
export function branchHeadRefName(branch: string): string {
  const ownerSeparator = branch.indexOf(':');
  return ownerSeparator === -1 ? branch : branch.slice(ownerSeparator + 1);
}

// ── Functions ────────────────────────────────────────────────

/**
 * Fetch PR metadata via `gh pr view --json`.
 */
export function getPRInfo(cwd: string, prNumber: number): ResultAsync<PRInfo, DomainError> {
  return ResultAsync.fromPromise(
    (async () => {
      const result = await execute(
        'gh',
        [
          'pr',
          'view',
          String(prNumber),
          '--json',
          'number,title,body,author,headRefName,baseRefName,additions,deletions,changedFiles',
        ],
        { cwd, timeout: 30_000, reject: false },
      );

      if (result.exitCode !== 0) {
        throw new Error(`gh pr view failed: ${result.stderr || result.stdout}`);
      }

      const data = JSON.parse(result.stdout);
      return {
        number: data.number ?? prNumber,
        title: data.title ?? '',
        body: data.body ?? '',
        author: data.author?.login ?? '',
        headBranch: data.headRefName ?? '',
        baseBranch: data.baseRefName ?? '',
        additions: data.additions ?? 0,
        deletions: data.deletions ?? 0,
        changedFiles: data.changedFiles ?? 0,
      } satisfies PRInfo;
    })(),
    (error) => {
      if (error instanceof ProcessExecutionError) {
        return processError(error.message, error.exitCode, error.stderr);
      }
      return internal(String(error));
    },
  );
}

/**
 * Fetch the unified diff of a PR via `gh pr diff`.
 */
export function getPRDiff(cwd: string, prNumber: number): ResultAsync<string, DomainError> {
  return ResultAsync.fromPromise(
    (async () => {
      const result = await execute('gh', ['pr', 'diff', String(prNumber)], {
        cwd,
        timeout: 60_000,
        reject: false,
        maxOutputBytes: LARGE_OUTPUT_BYTES,
      });

      if (result.exitCode !== 0) {
        throw new Error(`gh pr diff failed: ${result.stderr || result.stdout}`);
      }

      return result.stdout;
    })(),
    (error) => {
      if (error instanceof ProcessExecutionError) {
        return processError(error.message, error.exitCode, error.stderr);
      }
      return internal(String(error));
    },
  );
}

/**
 * Post a review on a PR via `gh pr review`.
 */
export function postPRReview(
  cwd: string,
  prNumber: number,
  body: string,
  event: ReviewEvent,
): ResultAsync<string, DomainError> {
  const flagMap: Record<ReviewEvent, string> = {
    APPROVE: '--approve',
    REQUEST_CHANGES: '--request-changes',
    COMMENT: '--comment',
  };

  return ResultAsync.fromPromise(
    execute('gh', ['pr', 'review', String(prNumber), flagMap[event], '--body', body], {
      cwd,
      timeout: 30_000,
    }).then((r) => r.stdout.trim()),
    (error) => {
      if (error instanceof ProcessExecutionError) {
        return processError(error.message, error.exitCode, error.stderr);
      }
      return internal(String(error));
    },
  );
}

/**
 * Look up an open PR for a given branch name via `gh pr list --head <branch>`.
 * Returns null when no PR exists or when `gh` is unavailable/unauthenticated.
 * Designed to fail silently — never breaks callers.
 */
// ── Publish Repository ──────────────────────────────────────

export interface PublishRepoOptions {
  name: string;
  description?: string;
  org?: string;
  private: boolean;
}

/**
 * List GitHub organizations the authenticated user belongs to.
 * Requires a valid GH_TOKEN.
 */
export function listGitHubOrgs(
  cwd: string,
  env?: Record<string, string>,
): ResultAsync<string[], DomainError> {
  return ResultAsync.fromPromise(
    execute('gh', ['api', 'user/memberships/orgs', '--jq', '.[].organization.login'], {
      cwd,
      timeout: 15_000,
      reject: false,
      env,
    }).then((r) => {
      if (r.exitCode !== 0) return [];
      return r.stdout.trim().split('\n').filter(Boolean);
    }),
    (error) => {
      if (error instanceof ProcessExecutionError) {
        return processError(error.message, error.exitCode, error.stderr);
      }
      return internal(String(error));
    },
  );
}

/**
 * Publish a local repository to GitHub.
 * Uses `gh repo create` with `--source . --remote origin --push` to create
 * the repo, add the remote, and push in one atomic operation.
 */
export function publishRepo(
  cwd: string,
  options: PublishRepoOptions,
  env?: Record<string, string>,
): ResultAsync<string, DomainError> {
  const repoName = options.org ? `${options.org}/${options.name}` : options.name;
  const args = [
    'repo',
    'create',
    repoName,
    options.private ? '--private' : '--public',
    '--source',
    '.',
    '--remote',
    'origin',
    '--push',
  ];
  if (options.description) {
    args.push('--description', options.description);
  }
  return ResultAsync.fromPromise(
    execute('gh', args, { cwd, timeout: 60_000, env }).then((r) => r.stdout.trim()),
    (error) => {
      if (error instanceof ProcessExecutionError) {
        return processError(error.message, error.exitCode, error.stderr);
      }
      return internal(String(error));
    },
  );
}

// ── PR Queries ──────────────────────────────────────────────

/** The fields every pull request lookup of a branch asks for. */
export const PR_FIELDS = ['number', 'url', 'state', 'headRefName', 'headRefOid', 'baseRefName'];

const GH_PR_LIST_SCHEMA = z.array(
  z
    .object({
      number: z.number(),
      url: z.string(),
      state: z.string().optional(),
      headRefName: z.string().optional(),
      headRefOid: z.string().optional(),
      baseRefName: z.string().optional(),
    })
    .passthrough(),
);

/**
 * The PR whose head is `branch`, `null` when there is none, or an error when
 * the lookup itself failed (gh exit code, timeout, auth, rate limit, bad
 * output). Callers that cache the answer must not cache a failure as "no PR".
 */
export function lookupPRForBranch(
  cwd: string,
  branch: string,
  env?: Record<string, string>,
): ResultAsync<BranchPRInfo | null, DomainError> {
  return ResultAsync.fromPromise(
    execute(
      'gh',
      [
        'pr',
        'list',
        '--head',
        branch,
        '--state',
        'all',
        '--json',
        PR_FIELDS.join(','),
        '--limit',
        '10',
      ],
      { cwd, timeout: 10_000, reject: false, env },
    ),
    (error) => internal(`gh pr list failed: ${String(error)}`),
  ).andThen((result) => {
    if (result.exitCode !== 0) {
      return errAsync(processError('gh pr list failed', result.exitCode, result.stderr));
    }
    // `--json` prints `[]` when there is no PR: empty output is a failure,
    // not a confirmed "no PR" a cache could keep.
    if (!result.stdout.trim()) return errAsync(internal('gh pr list returned no output'));
    const parsed = parseStoredJson(GH_PR_LIST_SCHEMA, result.stdout, 'gh pr list');
    if (!parsed.ok) return errAsync(internal(parsed.error));
    const expectedHeadRef = branchHeadRefName(branch);
    const pr = parsed.value.find((candidate) => candidate.headRefName === expectedHeadRef);
    return okAsync(pr ? toBranchPRInfo(pr) : null);
  });
}

export function toBranchPRInfo(pr: z.infer<typeof GH_PR_LIST_SCHEMA>[number]): BranchPRInfo {
  const info: BranchPRInfo = {
    prNumber: pr.number,
    prUrl: pr.url,
    // SAFETY: `gh pr list --json state` reports a PR's state as OPEN, CLOSED
    // or MERGED, the prState values; the schema only checks it is a string.
    prState: (pr.state ?? 'OPEN') as BranchPRInfo['prState'],
  };
  if (pr.headRefOid) info.headSha = pr.headRefOid;
  if (pr.baseRefName) info.baseBranch = pr.baseRefName;
  return info;
}

/** The repository's PRs read by {@link listRepoPRs}. */
export interface RepoPRListing {
  /** The PR {@link lookupPRForBranch} would answer for `branch`, `null` when none is listed. */
  prFor(branch: string): BranchPRInfo | null;
  /**
   * Whether every PR of the repository was listed. When false (the listing hit
   * its limit), a branch without a listed PR may still have an older one.
   */
  complete: boolean;
}

/**
 * Every PR of the repository (newest first, up to `limit`) in one `gh pr list`,
 * instead of one `--head` query per branch. Answers each branch the way
 * {@link lookupPRForBranch} does: the newest PR whose head is that branch.
 */
export function listRepoPRs(
  cwd: string,
  env?: Record<string, string>,
  limit = 1000,
): ResultAsync<RepoPRListing, DomainError> {
  return ResultAsync.fromPromise(
    execute(
      'gh',
      ['pr', 'list', '--state', 'all', '--json', PR_FIELDS.join(','), '--limit', String(limit)],
      // Pages of 100 through the GraphQL API: far slower than one branch's query.
      { cwd, timeout: 60_000, reject: false, env },
    ),
    (error) => internal(`gh pr list failed: ${String(error)}`),
  ).andThen((result) => {
    if (result.exitCode !== 0) {
      return errAsync(processError('gh pr list failed', result.exitCode, result.stderr));
    }
    if (!result.stdout.trim()) return errAsync(internal('gh pr list returned no output'));
    const parsed = parseStoredJson(GH_PR_LIST_SCHEMA, result.stdout, 'gh pr list');
    if (!parsed.ok) return errAsync(internal(parsed.error));
    const byHeadRef = new Map<string, BranchPRInfo>();
    for (const pr of parsed.value) {
      // Newest first: the first PR of a head ref is the one a `--head` query finds.
      if (pr.headRefName && !byHeadRef.has(pr.headRefName)) {
        byHeadRef.set(pr.headRefName, toBranchPRInfo(pr));
      }
    }
    return okAsync({
      prFor: (branch: string) => byHeadRef.get(branchHeadRefName(branch)) ?? null,
      complete: parsed.value.length < limit,
    });
  });
}

/** A pull request as the GraphQL queries here ask for it. */
export const PR_NODE_SCHEMA = z.object({
  number: z.number(),
  url: z.string(),
  state: z.string().optional(),
  headRefName: z.string().optional(),
  headRefOid: z.string().optional(),
  baseRefName: z.string().optional(),
});

const GH_PR_BATCH_SCHEMA = z.object({
  data: z.object({
    repository: z.record(z.string(), z.object({ nodes: z.array(PR_NODE_SCHEMA) })),
  }),
});

/** The GraphQL query {@link lookupPRsForBranches} sends for `count` branches. */
export function prBatchQuery(count: number): string {
  const vars = Array.from({ length: count }, (_, i) => `$b${i}:String!`).join(',');
  const fields = Array.from(
    { length: count },
    (_, i) =>
      `b${i}:pullRequests(headRefName:$b${i},first:1,states:[OPEN,CLOSED,MERGED],` +
      `orderBy:{field:CREATED_AT,direction:DESC}){nodes{${PR_FIELDS.join(' ')}}}`,
  ).join(' ');
  return `query($owner:String!,$name:String!,${vars}){repository(owner:$owner,name:$name){${fields}}}`;
}

/**
 * Parse the answer of {@link prBatchQuery}: each branch's newest PR, `null` when
 * it has none. A branch missing from the answer makes the whole answer a failure.
 */
export function parsePRBatch(
  stdout: string,
  branches: readonly string[],
  /** Who answered, for the error message. */
  source = 'gh api graphql',
): ResultAsync<Map<string, BranchPRInfo | null>, DomainError> {
  if (!stdout.trim()) return errAsync(internal(`${source} returned no output`));
  const parsed = parseStoredJson(GH_PR_BATCH_SCHEMA, stdout, source);
  if (!parsed.ok) return errAsync(internal(parsed.error));
  const repository = parsed.value.data.repository;
  const answers = new Map<string, BranchPRInfo | null>();
  for (const [i, branch] of branches.entries()) {
    const field = repository[`b${i}`];
    if (!field) return errAsync(internal(`${source}: no answer for branch ${branch}`));
    const expectedHeadRef = branchHeadRefName(branch);
    const pr = field.nodes.find((candidate) => candidate.headRefName === expectedHeadRef);
    answers.set(branch, pr ? toBranchPRInfo(pr) : null);
  }
  return okAsync(answers);
}

/**
 * The PR of each branch, like {@link lookupPRForBranch}, in ONE GraphQL call
 * (`gh api graphql`, one aliased `pullRequests(headRefName:)` per branch)
 * instead of one `gh pr list --head` process per branch. Branch names travel
 * as GraphQL variables, never inside the query text. Any failure fails the
 * whole batch: callers must not cache it as "no PR". `onStart` is called when
 * the `gh` process starts, after any wait for a place in the process pool.
 */
export function lookupPRsForBranches(
  cwd: string,
  branches: readonly string[],
  env?: Record<string, string>,
  onStart?: () => void,
): ResultAsync<Map<string, BranchPRInfo | null>, DomainError> {
  if (branches.length === 0) return okAsync(new Map());
  const args = ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}'];
  for (const [i, branch] of branches.entries())
    args.push('-f', `b${i}=${branchHeadRefName(branch)}`);
  args.push('-f', `query=${prBatchQuery(branches.length)}`);
  return ResultAsync.fromPromise(
    execute('gh', args, { cwd, timeout: 15_000, reject: false, env, onStart }),
    (error) => internal(`gh api graphql failed: ${String(error)}`),
  ).andThen((result) => {
    if (result.exitCode !== 0) {
      return errAsync(processError('gh api graphql failed', result.exitCode, result.stderr));
    }
    return parsePRBatch(result.stdout, branches);
  });
}

/** {@link lookupPRForBranch} with failures reported as "no PR". */
export async function getPRForBranch(
  cwd: string,
  branch: string,
  env?: Record<string, string>,
): Promise<BranchPRInfo | null> {
  return (await lookupPRForBranch(cwd, branch, env)).unwrapOr(null);
}

export interface CreatePullRequestOptions {
  title: string;
  body: string;
  baseBranch: string;
  headBranch: string;
  githubToken?: string;
}

export interface CreatedPullRequest {
  prUrl: string;
  prNumber: number | null;
}

/**
 * Create a pull request via `gh pr create` with optional member token.
 * Extracts the PR number from the returned URL when possible.
 */
export function createPullRequest(
  cwd: string,
  options: CreatePullRequestOptions,
): ResultAsync<CreatedPullRequest, DomainError> {
  const args = [
    'pr',
    'create',
    '--title',
    options.title,
    '--body',
    options.body,
    '--base',
    options.baseBranch,
    '--head',
    options.headBranch,
  ];
  const env = options.githubToken ? { GH_TOKEN: options.githubToken } : undefined;
  return ResultAsync.fromPromise(
    execute('gh', args, { cwd, timeout: 30_000, env }).then((r) => {
      const prUrl = r.stdout.trim().split('\n').pop()?.trim() ?? '';
      const match = /\/pull\/(\d+)\b/.exec(prUrl);
      const prNumber = match ? Number(match[1]) : null;
      return { prUrl, prNumber };
    }),
    (error) => {
      if (error instanceof ProcessExecutionError) {
        return processError(error.message, error.exitCode, error.stderr);
      }
      return internal(String(error));
    },
  );
}
