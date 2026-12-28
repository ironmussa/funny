/**
 * A project's GitHub issues: writes from the Issues tab, and what a `#N`
 * reference names. Browser-safe: the
 * runner route validates against these limits and the client uses the types.
 */

/** The most issues one delete request takes (deletes run one at a time on GitHub). */
export const MAX_ISSUES_PER_DELETE = 50;

/** What `POST /api/github/issues-delete` answers. */
export interface DeleteIssuesResult {
  deleted: number[];
  failed: Array<{ issueNumber: number; message: string }>;
}

/** The most issues one add-labels request takes (GitHub is written one issue at a time). */
export const MAX_ISSUES_PER_LABEL = 50;

/** The most labels one add-labels request puts on each issue. */
export const MAX_LABELS_PER_ADD = 5;

/** What `POST /api/github/issues-labels` answers. */
export interface AddIssueLabelsResult {
  labeled: number[];
  failed: Array<{ issueNumber: number; message: string }>;
}

/** The most issues one bulk request takes (GitHub is written one issue at a time). */
export const MAX_ISSUES_PER_BULK = 50;

/** The actions GitHub's issue list offers on a selection: mark as, add labels, assign. */
export type IssueBulkAction =
  | { kind: 'close'; reason: 'completed' | 'not_planned' }
  | { kind: 'reopen' }
  | { kind: 'add-labels'; labels: string[] }
  | { kind: 'add-assignees'; assignees: string[] };

/** What `POST /api/github/issues-bulk` answers. */
export interface IssueBulkResult {
  updated: number[];
  failed: Array<{ issueNumber: number; message: string }>;
}

/**
 * What `GET /api/github/item` answers: the issue or pull request a number of
 * the project's repository names (GitHub counts both with one sequence).
 */
export interface GitHubItemSummary {
  kind: 'issue' | 'pr';
  number: number;
  title: string;
  state: 'open' | 'closed' | 'merged';
  url: string;
}
