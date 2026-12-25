/**
 * @domain subdomain: Runner Infrastructure
 * @domain type: value-object
 * @domain layer: domain
 */

/** A file of `repo` on `branch`, as a page. */
export function githubFileUrl(repo: string, branch: string, path: string): string {
  const encoded = [...branch.split('/'), ...path.split('/')].map(encodeURIComponent).join('/');
  return `https://github.com/${repo}/blob/${encoded}`;
}

/** `owner/name` of a GitHub https or ssh URL, or null for anything else. */
export function githubRepoOf(url: string | null | undefined): string | null {
  if (!url) return null;
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url) ??
    /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(url);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}
