/**
 * Many numbered items (issues, pull requests) of one repository in one GitHub
 * request: a GraphQL query with an alias per number. Reading them one by one
 * over REST costs one call each from the installation's 5,000 an hour; a caller
 * that looks at everything it waits on every minute spent them all.
 */

import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type { GithubCallError, RepoGithub } from './repo-github.js';

/** Items asked for per GraphQL request (GitHub caps a query's cost, not its aliases). */
const CHUNK = 50;

interface GraphqlAnswer<Raw> {
  data?: { repository: Record<string, Raw | null> | null } | null;
  errors?: Array<{ message: string; type?: string }>;
}

/** What is asked of each number, and what its answer becomes. */
export interface NumberedItem<Raw, T> {
  /** What the items are, for the error of a failed read. */
  what: string;
  /** The prefix of each number's alias (`pr` asks `pr12: …`). */
  alias: string;
  /** The field of the repository that answers number `n`, with its selection. */
  select(n: number): string;
  map(raw: Raw): T;
}

function chunk<Raw, T>(
  github: RepoGithub,
  repo: string,
  numbers: readonly number[],
  item: NumberedItem<Raw, T>,
): ResultAsync<Array<[number, T]>, GithubCallError> {
  const [owner, name] = repo.split('/');
  const fields = numbers.map((n) => `${item.alias}${n}: ${item.select(n)}`).join(' ');
  const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`;
  return github
    .json<GraphqlAnswer<Raw>>(
      repo,
      'POST',
      '/graphql',
      { query, variables: { owner, name } },
      'query',
    )
    .andThen((answer) => {
      const found = answer.data?.repository;
      // A number GitHub does not know, or refuses, comes back null with an
      // error of its own; no repository at all is a failure of the whole request.
      if (!found) {
        const why = answer.errors?.[0]?.message ?? 'no repository in the answer';
        return errAsync<Array<[number, T]>, GithubCallError>({
          message: `GitHub could not read the ${item.what} of ${repo}: ${why}`,
        });
      }
      return okAsync(
        numbers.flatMap((n): Array<[number, T]> => {
          const raw = found[`${item.alias}${n}`];
          return raw ? [[n, item.map(raw)]] : [];
        }),
      );
    });
}

/**
 * Each of `numbers` in `repo` as `item` reads it, with one request per 50. A
 * number without an answer is left out of the map; a failed request fails the
 * whole read.
 */
export function itemsByNumber<Raw, T>(
  github: RepoGithub,
  repo: string,
  numbers: readonly number[],
  item: NumberedItem<Raw, T>,
): ResultAsync<Map<number, T>, GithubCallError> {
  const unique = [...new Set(numbers)].filter((n) => Number.isSafeInteger(n) && n > 0);
  let result: ResultAsync<Map<number, T>, GithubCallError> = okAsync(new Map());
  for (let i = 0; i < unique.length; i += CHUNK) {
    const part = unique.slice(i, i + CHUNK);
    result = result.andThen((all) =>
      chunk(github, repo, part, item).map((entries) => new Map([...all, ...entries])),
    );
  }
  return result;
}
