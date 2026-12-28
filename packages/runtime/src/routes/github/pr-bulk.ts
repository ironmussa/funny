/**
 * POST /prs-bulk: the actions GitHub's pull request list offers on a
 * selection (mark as open or closed, add labels, assign), on several pull
 * requests of a project's repository with the caller's GitHub token. A pull
 * request GitHub refuses is reported with GitHub's message and the others are
 * still written. The whole request is recorded as one `github.write` activity.
 */
import {
  MAX_PRS_PER_BULK,
  type PRBulkAction,
  type PRBulkResult,
} from '@funny/shared/contracts/github-prs';
import { Hono, type Context } from 'hono';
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

export const prBulkRoutes = new Hono<HonoEnv>();

const actionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('close') }),
  z.object({ kind: z.literal('reopen') }),
  addLabelsAction,
  addAssigneesAction,
]);

const bulkBodySchema = z.object({
  projectId: z.string().min(1),
  prNumbers: z.array(z.number().int().positive()).min(1).max(MAX_PRS_PER_BULK),
  action: actionSchema,
});

/** The GitHub request one pull request needs for the action. */
function requestFor(repo: BulkRepo, prNumber: number, action: PRBulkAction): BulkWriteRequest {
  if (action.kind === 'add-labels' || action.kind === 'add-assignees') {
    return addValuesRequest(repo, prNumber, action);
  }
  return {
    path: `/repos/${repo.owner}/${repo.repo}/pulls/${prNumber}`,
    method: 'PATCH',
    body: { state: action.kind === 'close' ? 'closed' : 'open' },
  };
}

async function updatePRs(
  c: Context<HonoEnv>,
  repo: BulkRepo,
  prNumbers: number[],
  action: PRBulkAction,
): Promise<Response> {
  const { updated, failed } = await writeEach(repo, prNumbers, (n) => requestFor(repo, n, action));
  const result: PRBulkResult = {
    updated,
    failed: failed.map(({ number, message }) => ({ prNumber: number, message })),
  };
  if (updated.length === 0) {
    return c.json({ ...result, error: failed[0]?.message ?? 'No pull request was updated' }, 502);
  }
  return c.json(result);
}

function activityTitle(action: PRBulkAction, prNumbers: number[]): string {
  const what = prNumbers.length === 1 ? `#${prNumbers[0]}` : `${prNumbers.length} pull requests`;
  switch (action.kind) {
    case 'close':
      return `Close ${what}`;
    case 'reopen':
      return `Reopen ${what}`;
    case 'add-labels':
      return `Label ${what} ${action.labels.join(', ')}`;
    case 'add-assignees':
      return `Assign ${what} to ${action.assignees.join(', ')}`;
  }
}

const EFFECT = {
  close: 'pr-closed',
  reopen: 'pr-reopened',
  'add-labels': 'pr-updated',
  'add-assignees': 'pr-updated',
} as const;

prBulkRoutes.post('/prs-bulk', async (c) => {
  const parsed = await parseJsonBody(c, bulkBodySchema);
  if (parsed.isErr()) return c.json({ error: parsed.error.message }, 400);
  const { projectId, action } = parsed.value;
  const prNumbers = [...new Set(parsed.value.prNumbers)];

  const repo = await githubRepoFor(c, projectId);
  if (repo instanceof Response) return repo;

  return recordedGithubWrite(
    {
      userId: c.get('userId'),
      projectId,
      title: activityTitle(action, prNumbers),
      input: {
        action: 'pr-bulk',
        prNumber: prNumbers.length === 1 ? prNumbers[0] : undefined,
        repo: `${repo.owner}/${repo.repo}`,
      },
      effectsOf: (body) =>
        Array.isArray(body.updated)
          ? body.updated.map((n) => ({ effect: EFFECT[action.kind], target: `#${n}` }))
          : [],
    },
    () => updatePRs(c, repo, prNumbers, action),
  );
});
