/**
 * What the bulk edits of issues and pull requests share: the values they take,
 * and writing one GitHub request per item. An item GitHub refuses is reported
 * with GitHub's message and the others are still written.
 */
import { MAX_VALUES_PER_BULK } from '@funny/shared/contracts/github-prs';
import { z } from 'zod';

import { githubApiFetch } from './helpers.js';

export type BulkRepo = { owner: string; repo: string; token: string };

export interface BulkWriteRequest {
  path: string;
  method: 'PATCH' | 'POST';
  body: object;
}

const values = (max: number) =>
  z.array(z.string().trim().min(1).max(max)).min(1).max(MAX_VALUES_PER_BULK);

// GitHub's limit on a label's name is 50 characters, on a login 39.
export const addLabelsAction = z.object({ kind: z.literal('add-labels'), labels: values(50) });
export const addAssigneesAction = z.object({
  kind: z.literal('add-assignees'),
  assignees: values(39),
});

/** The request that adds labels or assignees: the same for an issue and a pull request. */
export function addValuesRequest(
  repo: BulkRepo,
  number: number,
  action: z.infer<typeof addLabelsAction> | z.infer<typeof addAssigneesAction>,
): BulkWriteRequest {
  const base = `/repos/${repo.owner}/${repo.repo}/issues/${number}`;
  return action.kind === 'add-labels'
    ? { path: `${base}/labels`, method: 'POST', body: { labels: action.labels } }
    : { path: `${base}/assignees`, method: 'POST', body: { assignees: action.assignees } };
}

/** GitHub's error body: only its message is shown. */
const githubErrorSchema = z.object({ message: z.string() });

/** Null when GitHub accepted the write, else why not. */
async function writeOne(repo: BulkRepo, req: BulkWriteRequest): Promise<string | null> {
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
export async function writeEach(
  repo: BulkRepo,
  numbers: number[],
  requestFor: (number: number) => BulkWriteRequest,
) {
  const updated: number[] = [];
  const failed: Array<{ number: number; message: string }> = [];
  for (const number of numbers) {
    const message = await writeOne(repo, requestFor(number));
    if (message === null) updated.push(number);
    else failed.push({ number, message });
  }
  return { updated, failed };
}
