/** Take this window to another page: GitHub's, or back to where a trip there began. */
export function leaveTo(url: string): void {
  window.location.assign(url);
}

/** The page the user is on, for a trip to GitHub to come back to. */
export function currentPage(): string {
  return `${window.location.pathname}${window.location.search}`;
}
