/**
 * POST /issues-bulk: the actions GitHub's issue list offers on a selection
 * (mark as open, completed or not planned, add labels, assign), on several
 * issues of a project's repository with the caller's GitHub token. The whole
 * request is recorded as one `github.write` activity.
 */
import {
  MAX_ISSUES_PER_BULK,
  type IssueBulkAction,
  type IssueBulkResult,
} from '@funny/shared/contracts/github-issues';
import { Hono } from 'hono';
import { z } from 'zod';

import { recordedGithubWrite } from '../../services/github-write-activity.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { parseJsonBody } from '../../validation/request.js';
import {
  addAssigneesAction,
  addLabelsAction,
  addValuesRequest,
  writeEach,
  type BulkRepo,
  type BulkWriteRequest,
} from './bulk-write.js';
import { githubRepoFor } from './helpers.js';

export const issueBulkRoutes = new Hono<HonoEnv>();

const bulkBodySchema = z.object({
  projectId: z.string().min(1),
  issueNumbers: z.array(z.number().int().positive()).min(1).max(MAX_ISSUES_PER_BULK),
  action: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('close'), reason: z.enum(['completed', 'not_planned']) }),
    z.object({ kind: z.literal('reopen') }),
    addLabelsAction,
    addAssigneesAction,
  ]),
});

/** The GitHub request one issue needs for the action. */
function requestFor(repo: BulkRepo, issue: number, action: IssueBulkAction): BulkWriteRequest {
  if (action.kind === 'add-labels' || action.kind === 'add-assignees') {
    return addValuesRequest(repo, issue, action);
  }
  return {
    path: `/repos/${repo.owner}/${repo.repo}/issues/${issue}`,
    method: 'PATCH',
    body:
      action.kind === 'close'
        ? { state: 'closed', state_reason: action.reason }
        : { state: 'open' },
  };
}

function activityTitle(action: IssueBulkAction, issues: number[]): string {
  const what = issues.length === 1 ? `issue #${issues[0]}` : `${issues.length} issues`;
  if (action.kind === 'close') {
    return `Close ${what} as ${action.reason === 'completed' ? 'completed' : 'not planned'}`;
  }
  if (action.kind === 'reopen') return `Reopen ${what}`;
  return action.kind === 'add-labels'
    ? `Label ${what} ${action.labels.join(', ')}`
    : `Assign ${what} to ${action.assignees.join(', ')}`;
}

const EFFECT = {
  close: 'issue-closed',
  reopen: 'issue-reopened',
  'add-labels': 'issue-labeled',
  'add-assignees': 'issue-updated',
} as const;

issueBulkRoutes.post('/issues-bulk', async (c) => {
  const parsed = await parseJsonBody(c, bulkBodySchema);
  if (parsed.isErr()) return c.json({ error: parsed.error.message }, 400);
  const { projectId, action } = parsed.value;
  const issues = [...new Set(parsed.value.issueNumbers)];

  const repo = await githubRepoFor(c, projectId);
  if (repo instanceof Response) return repo;

  return recordedGithubWrite(
    {
      userId: c.get('userId'),
      projectId,
      title: activityTitle(action, issues),
      input: { action: 'issue-bulk', repo: `${repo.owner}/${repo.repo}` },
      effectsOf: (body) =>
        Array.isArray(body.updated)
          ? body.updated.map((n) => ({ effect: EFFECT[action.kind], target: `#${n}` }))
          : [],
    },
    async () => {
      const { updated, failed } = await writeEach(repo, issues, (n) => requestFor(repo, n, action));
      const result: IssueBulkResult = {
        updated,
        failed: failed.map(({ number, message }) => ({ issueNumber: number, message })),
      };
      return updated.length > 0
        ? c.json(result)
        : c.json({ ...result, error: failed[0]?.message ?? 'No issue was updated' }, 502);
    },
  );
});
