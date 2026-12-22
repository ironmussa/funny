/**
 * The pull requests of a repository's branches, asked of GitHub's GraphQL API
 * through the gateway (`@funny/core/github-api`) with a token, instead of one
 * `gh` process per question: no process to start and no place to wait for in
 * the process pool, a timeout, and the credential's rate limit respected with
 * every other GitHub call of the process.
 *
 * Same answers as the `gh` versions in `github.ts` (`lookupPRsForBranches`,
 * `listRepoPRs`), which remain for a repository these cannot ask about (a
 * host that is not github.com, no token).
 */

import { internal, type DomainError } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { err, errAsync, ok, okAsync, ResultAsync, type Result } from 'neverthrow';
import { z } from 'zod';

import { githubGateway, type GithubGateway } from '../github-api/index.js';
import {
  branchHeadRefName,
  parsePRBatch,
  PR_FIELDS,
  PR_NODE_SCHEMA,
  prBatchQuery,
  toBranchPRInfo,
  type BranchPRInfo,
  type RepoPRListing,
} from './github.js';

/** The repository to ask about, and the token to ask with. */
export interface GithubRepoTarget {
  owner: string;
  repo: string;
  token: string;
}

const SOURCE = 'GitHub GraphQL';
/** As long as the `gh` call these replace was given. */
const QUERY_TIMEOUT_MS = 15_000;
/** GitHub's largest page. */
const LIST_PAGE = 100;

const GRAPHQL_ERRORS_SCHEMA = z.object({
  errors: z.array(z.object({ message: z.string() })).optional(),
});

type GraphQLVariables = Record<string, string | number | null>;

/** The body of GitHub's answer to a query, or why there is none to use. */
function graphql(
  gateway: GithubGateway,
  target: GithubRepoTarget,
  query: string,
  variables: GraphQLVariables,
): ResultAsync<string, DomainError> {
  return gateway
    .request({
      method: 'POST',
      path: '/graphql',
      authorization: `Bearer ${target.token}`,
      body: JSON.stringify({ query, variables }),
      reads: true,
      timeoutMs: QUERY_TIMEOUT_MS,
    })
    .mapErr((error) => internal(`${SOURCE} failed: ${error.message}`))
    .andThen((res) =>
      ResultAsync.fromPromise(res.text(), () => internal(`${SOURCE}: unreadable answer`)).andThen(
        (text): Result<string, DomainError> => {
          if (!res.ok) return err(internal(`${SOURCE} failed: GitHub answered ${res.status}`));
          // GitHub answers 200 to a query it refused, with the reasons in `errors`.
          const refused = parseStoredJson(GRAPHQL_ERRORS_SCHEMA, text, SOURCE);
          const reasons = refused.ok ? (refused.value.errors ?? []) : [];
          if (reasons.length === 0) return ok(text);
          return err(internal(`${SOURCE} failed: ${reasons.map((e) => e.message).join('; ')}`));
        },
      ),
    );
}

/**
 * The PR of each branch (`null` when it has none) in one GraphQL call. Any
 * failure fails the whole batch: callers must not cache it as "no PR".
 */
export function lookupPRsForBranchesWithToken(
  target: GithubRepoTarget,
  branches: readonly string[],
  gateway: GithubGateway = githubGateway,
): ResultAsync<Map<string, BranchPRInfo | null>, DomainError> {
  if (branches.length === 0) return okAsync(new Map());
  const variables = {
    owner: target.owner,
    name: target.repo,
    ...Object.fromEntries(branches.map((branch, i) => [`b${i}`, branchHeadRefName(branch)])),
  };
  return graphql(gateway, target, prBatchQuery(branches.length), variables).andThen((body) =>
    parsePRBatch(body, branches, SOURCE),
  );
}

const PR_LIST_QUERY =
  'query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){' +
  `pullRequests(first:${LIST_PAGE},after:$after,states:[OPEN,CLOSED,MERGED],` +
  'orderBy:{field:CREATED_AT,direction:DESC}){nodes{' +
  PR_FIELDS.join(' ') +
  '}' +
  ' pageInfo{hasNextPage endCursor}}}}';

const PR_LIST_SCHEMA = z.object({
  data: z.object({
    repository: z.object({
      pullRequests: z.object({
        nodes: z.array(PR_NODE_SCHEMA),
        pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
      }),
    }),
  }),
});

type ListedPage = z.infer<typeof PR_LIST_SCHEMA>['data']['repository']['pullRequests'];

function listPage(
  gateway: GithubGateway,
  target: GithubRepoTarget,
  after: string | null,
): ResultAsync<ListedPage, DomainError> {
  const variables = { owner: target.owner, name: target.repo, after };
  return graphql(gateway, target, PR_LIST_QUERY, variables).andThen((body) => {
    const parsed = parseStoredJson(PR_LIST_SCHEMA, body, SOURCE);
    return parsed.ok
      ? okAsync(parsed.value.data.repository.pullRequests)
      : errAsync(internal(parsed.error));
  });
}

async function listPages(
  gateway: GithubGateway,
  target: GithubRepoTarget,
  limit: number,
): Promise<Result<RepoPRListing, DomainError>> {
  const byHeadRef = new Map<string, BranchPRInfo>();
  let after: string | null = null;
  let complete = false;
  for (let read = 0; read < limit && !complete; read += LIST_PAGE) {
    const page = await listPage(gateway, target, after);
    if (page.isErr()) return err(page.error);
    for (const pr of page.value.nodes) {
      // Newest first: the first PR of a head ref is the one a lookup by branch finds.
      if (pr.headRefName && !byHeadRef.has(pr.headRefName)) {
        byHeadRef.set(pr.headRefName, toBranchPRInfo(pr));
      }
    }
    after = page.value.pageInfo.endCursor;
    complete = !page.value.pageInfo.hasNextPage || after === null;
  }
  return ok({
    prFor: (branch: string) => byHeadRef.get(branchHeadRefName(branch)) ?? null,
    complete,
  });
}

/**
 * Every PR of the repository (newest first, up to `limit`), read in pages of
 * 100. Answers each branch like {@link lookupPRsForBranchesWithToken}:
 * the newest PR whose head is that branch.
 */
export function listRepoPRsWithToken(
  target: GithubRepoTarget,
  limit = 1000,
  gateway: GithubGateway = githubGateway,
): ResultAsync<RepoPRListing, DomainError> {
  return new ResultAsync(listPages(gateway, target, limit));
}
