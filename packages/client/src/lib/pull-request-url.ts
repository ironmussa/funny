/** The repository of a pull request's URL (`https://github.com/o/r`), or null. */
export function repoUrlOfPullRequest(prUrl: string | null | undefined): string | null {
  return prUrl?.match(/^(https?:\/\/[^/]+\/[^/]+\/[^/]+)\/pull\/\d+/)?.[1] ?? null;
}

/** Where a commit is in the pull request's repository; undefined without a pull request. */
export function commitUrlOfPullRequest(
  prUrl: string | null | undefined,
  sha: string,
): string | undefined {
  const repo = repoUrlOfPullRequest(prUrl);
  return repo ? `${repo}/commit/${sha}` : undefined;
}

/** The number of a GitHub pull request URL, or null. */
export function pullRequestNumber(url: string | null | undefined): number | null {
  const match = url?.match(/\/pull\/(\d+)/)?.[1];
  return match ? Number(match) : null;
}
