/** What GitHub added to the address it returned the browser to. */
export interface GithubReturn {
  code?: string;
  state?: string;
  setupAction?: string;
  error?: string;
}

/**
 * Read a return from GitHub (`/github/callback`) and take it out of the address
 * bar and the history at once: a code there would reach logs, a reload or a
 * shared link. Null on any other page.
 */
export function takeGithubReturn(
  location: Pick<Location, 'pathname' | 'search'> = window.location,
  history: Pick<History, 'replaceState'> = window.history,
): GithubReturn | null {
  if (!/^\/github\/callback\/?$/.test(location.pathname)) return null;
  const query = new URLSearchParams(location.search);
  if (location.search) history.replaceState(null, '', location.pathname);
  return {
    code: query.get('code') || undefined,
    state: query.get('state') || undefined,
    setupAction: query.get('setup_action') || undefined,
    error: query.get('error') || undefined,
  };
}
