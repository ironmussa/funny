/**
 * POST /prs-bulk: the actions GitHub's pull request list offers on a
 * selection (mark as open or closed, add labels, assign), on several pull
 * requests of a project's repository with the caller's GitHub token. A pull
 * request GitHub refuses is reported with GitHub's message and the others are
 * still written. The whole request is recorded as one `github.write` activity.
 */
import {
  MAX_PRS_PER_BULK,
  MAX_VALUES_PER_BULK,
  type PRBulkAction,
  type PRBulkResult,
} from '@funny/shared/contracts/github-prs';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { recordedGithubWrite } from '../../services/github-write-activity.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { parseJsonBody } from '../../validation/request.js';
import { githubApiFetch, githubRepoFor } from './helpers.js';

export const prBulkRoutes = new Hono<HonoEnv>();

// GitHub's limit on a label's name is 50 characters, on a login 39.
const values = (max: number) =>
  z.array(z.string().trim().min(1).max(max)).min(1).max(MAX_VALUES_PER_BULK);

const actionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('close') }),
  z.object({ kind: z.literal('reopen') }),
  z.object({ kind: z.literal('add-labels'), labels: values(50) }),
  z.object({ kind: z.literal('add-assignees'), assignees: values(39) }),
]);

const bulkBodySchema = z.object({
  projectId: z.string().min(1),
  prNumbers: z.array(z.number().int().positive()).min(1).max(MAX_PRS_PER_BULK),
  action: actionSchema,
});

/** GitHub's error body: only its message is shown. */
const githubErrorSchema = z.object({ message: z.string() });

type Repo = { owner: string; repo: string; token: string };

/** The GitHub request one pull request needs for the action. */
function requestFor(repo: Repo, prNumber: number, action: PRBulkAction) {
  const base = `/repos/${repo.owner}/${repo.repo}`;
  switch (action.kind) {
    case 'close':
    case 'reopen':
      return {
        path: `${base}/pulls/${prNumber}`,
        method: 'PATCH',
        body: { state: action.kind === 'close' ? 'closed' : 'open' },
      };
    case 'add-labels':
      return {
        path: `${base}/issues/${prNumber}/labels`,
        method: 'POST',
        body: { labels: action.labels },
      };
    case 'add-assignees':
      return {
        path: `${base}/issues/${prNumber}/assignees`,
        method: 'POST',
        body: { assignees: action.assignees },
      };
  }
}

async function updateOne(repo: Repo, prNumber: number, action: PRBulkAction) {
  const req = requestFor(repo, prNumber, action);
  try {
    const res = await githubApiFetch(req.path, repo.token, {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body),
    });
    if (res.ok) return null;
    const body = githubErrorSchema.safeParse(await res.json().catch(() => null));
    return body.success ? body.data.message : `HTTP ${res.status}`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** One at a time: GitHub counts writes against a secondary rate limit. */
async function updatePRs(
  c: Context<HonoEnv>,
  repo: Repo,
  prNumbers: number[],
  action: PRBulkAction,
): Promise<Response> {
  const result: PRBulkResult = { updated: [], failed: [] };
  for (const prNumber of prNumbers) {
    const message = await updateOne(repo, prNumber, action);
    if (message === null) result.updated.push(prNumber);
    else result.failed.push({ prNumber, message });
  }
  if (result.updated.length === 0) {
    return c.json(
      { ...result, error: result.failed[0]?.message ?? 'No pull request was updated' },
      502,
    );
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
