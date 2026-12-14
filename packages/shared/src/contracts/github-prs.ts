/**
 * Bulk writes to a project's pull requests from the Pull Requests tab, the
 * actions GitHub's pull request list offers on a selection: mark as open or
 * closed, add labels, assign. Browser-safe: the runner route validates against
 * these limits and the client uses the types.
 */

/** The most pull requests one bulk request takes (GitHub is written one at a time). */
export const MAX_PRS_PER_BULK = 50;

/** The most labels or assignees one bulk request adds to each pull request. */
export const MAX_VALUES_PER_BULK = 10;

export type PRBulkAction =
  | { kind: 'close' }
  | { kind: 'reopen' }
  | { kind: 'add-labels'; labels: string[] }
  | { kind: 'add-assignees'; assignees: string[] };

/** What `POST /api/github/prs-bulk` answers. */
export interface PRBulkResult {
  updated: number[];
  failed: Array<{ prNumber: number; message: string }>;
}
