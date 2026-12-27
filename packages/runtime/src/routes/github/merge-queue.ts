/**
 * The workbench's Merge queue tool: the GitHub merge queue of a branch of the
 * project's repository (its entries, their state, checks and estimated time
 * to merge), and taking a pull request out of it. Both go out with the
 * caller's own GitHub token (`githubRepoFor`), as GraphQL: the REST API has
 * no merge queue.
 *
 * Dequeue takes a pull request NUMBER and looks its node id up in the
 * project's repository, so it can never reach a pull request of another
 * repository the token can write.
 */

import type {
  MergeQueueCheck,
  MergeQueueChecksState,
  MergeQueueEntry,
  MergeQueueEntryState,
  MergeQueueView,
} from '@funny/shared';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { parseJsonBody } from '../../validation/request.js';
import { githubGraphQL, githubRepoFor } from './helpers.js';

export const mergeQueueRoutes = new Hono<HonoEnv>();

/** GitHub keeps a queue short; one page covers it. */
const MAX_ENTRIES = 50;

const MERGE_QUEUE_QUERY = `
  query MergeQueue($owner: String!, $repo: String!, $branch: String, $first: Int!) {
    repository(owner: $owner, name: $repo) {
      defaultBranchRef { name }
      mergeQueue(branch: $branch) {
        url
        entries(first: $first) {
          nodes {
            position
            state
            enqueuedAt
            estimatedTimeToMerge
            solo
            enqueuer { __typename login avatarUrl }
            headCommit {
              oid
              statusCheckRollup {
                state
                contexts(first: 50) {
                  nodes {
                    kind: __typename
                    ... on CheckRun { name status conclusion detailsUrl }
                    ... on StatusContext { context state targetUrl }
                  }
                }
              }
            }
            pullRequest {
              number
              title
              url
              headRefName
              author { __typename login avatarUrl }
            }
          }
        }
      }
    }
  }
`;

const PULL_REQUEST_ID_QUERY = `
  query PullRequestId($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) { id }
    }
  }
`;

const DEQUEUE_MUTATION = `
  mutation Dequeue($id: ID!) {
    dequeuePullRequest(input: { id: $id }) { clientMutationId }
  }
`;

interface UserNode {
  login: string;
  avatarUrl: string;
}

interface ContextNode {
  kind?: string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  detailsUrl?: string | null;
  context?: string;
  state?: string;
  targetUrl?: string | null;
}

interface EntryNode {
  position: number;
  state: string;
  enqueuedAt: string;
  estimatedTimeToMerge: number | null;
  solo: boolean;
  enqueuer: UserNode | null;
  headCommit: {
    oid: string;
    statusCheckRollup: { state: string; contexts: { nodes: (ContextNode | null)[] } } | null;
  } | null;
  pullRequest: {
    number: number;
    title: string;
    url: string;
    headRefName: string;
    author: UserNode | null;
  } | null;
}

interface MergeQueueData {
  repository: {
    defaultBranchRef: { name: string } | null;
    mergeQueue: { url: string; entries: { nodes: (EntryNode | null)[] } } | null;
  } | null;
}

const ENTRY_STATES: readonly MergeQueueEntryState[] = [
  'queued',
  'awaiting_checks',
  'mergeable',
  'unmergeable',
  'locked',
];

const CHECKS_STATES = ['success', 'failure', 'error', 'pending', 'expected'] as const;

function entryState(raw: string): MergeQueueEntryState {
  const state = raw.toLowerCase();
  return ENTRY_STATES.find((s) => s === state) ?? 'queued';
}

function checksState(raw: string | undefined): MergeQueueChecksState {
  const state = raw?.toLowerCase();
  return CHECKS_STATES.find((s) => s === state) ?? null;
}

const user = (node: UserNode | null) =>
  node ? { login: node.login, avatar_url: node.avatarUrl } : null;

/** A check run folds its status and conclusion into one state; a status context has one. */
function mapCheck(node: ContextNode): MergeQueueCheck {
  if (node.kind === 'StatusContext') {
    return {
      name: node.context ?? '',
      state: (node.state ?? 'pending').toLowerCase(),
      url: node.targetUrl ?? null,
    };
  }
  const done = node.status === 'COMPLETED';
  return {
    name: node.name ?? '',
    state: done ? (node.conclusion ?? 'neutral').toLowerCase() : 'pending',
    url: node.detailsUrl ?? null,
  };
}

function mapEntry(node: EntryNode): MergeQueueEntry | null {
  if (!node.pullRequest) return null;
  const rollup = node.headCommit?.statusCheckRollup ?? null;
  return {
    position: node.position,
    state: entryState(node.state),
    enqueuedAt: node.enqueuedAt,
    estimatedSecondsToMerge: node.estimatedTimeToMerge ?? null,
    solo: node.solo,
    enqueuer: user(node.enqueuer),
    pr: {
      number: node.pullRequest.number,
      title: node.pullRequest.title,
      url: node.pullRequest.url,
      author: user(node.pullRequest.author),
      headRefName: node.pullRequest.headRefName,
    },
    headSha: node.headCommit?.oid ?? null,
    checksState: checksState(rollup?.state),
    checks: (rollup?.contexts.nodes ?? [])
      .filter((c): c is ContextNode => c !== null)
      .map(mapCheck),
  };
}

/** GitHub's answer as the tool's view. A branch without a merge queue is `enabled: false`. */
function mapMergeQueue(data: MergeQueueData, branch: string | null): MergeQueueView {
  const repository = data.repository;
  const queue = repository?.mergeQueue ?? null;
  const entries = (queue?.entries.nodes ?? [])
    .filter((n): n is EntryNode => n !== null)
    .map(mapEntry)
    .filter((e): e is MergeQueueEntry => e !== null)
    .sort((a, b) => a.position - b.position);
  return {
    branch: branch ?? repository?.defaultBranchRef?.name ?? '',
    enabled: queue !== null,
    url: queue?.url ?? null,
    entries,
  };
}

function upstreamFailure(c: Context<HonoEnv>, action: string, error: Error) {
  const message = error.message;
  log.warn('github merge queue request failed', {
    namespace: 'github-merge-queue',
    action,
    error: message,
  });
  return c.json({ error: message }, 502);
}

const listQuerySchema = z.object({
  projectId: z.string().min(1),
  branch: z.string().min(1).max(255).optional(),
});

// ── GET /merge-queue — a branch's merge queue (the default branch without one) ──

mergeQueueRoutes.get('/merge-queue', async (c) => {
  const parsed = listQuerySchema.safeParse({
    projectId: c.req.query('projectId'),
    branch: c.req.query('branch') || undefined,
  });
  if (!parsed.success) return c.json({ error: 'projectId is required' }, 400);
  const { projectId, branch } = parsed.data;

  const ctx = await githubRepoFor(c, projectId);
  if (ctx instanceof Response) return ctx;

  try {
    const data = await githubGraphQL<MergeQueueData>(
      MERGE_QUEUE_QUERY,
      { owner: ctx.owner, repo: ctx.repo, branch, first: MAX_ENTRIES },
      ctx.token,
    );
    return c.json(mapMergeQueue(data, branch ?? null));
  } catch (error: any) {
    return upstreamFailure(c, 'list', error);
  }
});

// ── POST /merge-queue/dequeue — take a pull request out of the queue ──

const dequeueBodySchema = z.object({
  projectId: z.string().min(1),
  prNumber: z.coerce.number().int().positive(),
});

mergeQueueRoutes.post('/merge-queue/dequeue', async (c) => {
  const parsed = await parseJsonBody(c, dequeueBodySchema);
  if (parsed.isErr()) return c.json({ error: 'projectId and prNumber are required' }, 400);
  const { projectId, prNumber } = parsed.value;

  const ctx = await githubRepoFor(c, projectId);
  if (ctx instanceof Response) return ctx;

  try {
    const found = await githubGraphQL<{
      repository: { pullRequest: { id: string } | null } | null;
    }>(PULL_REQUEST_ID_QUERY, { owner: ctx.owner, repo: ctx.repo, number: prNumber }, ctx.token);
    const id = found.repository?.pullRequest?.id;
    if (!id) return c.json({ error: `Pull request #${prNumber} not found` }, 404);
    await githubGraphQL(DEQUEUE_MUTATION, { id }, ctx.token);
    return c.json({ ok: true });
  } catch (error: any) {
    return upstreamFailure(c, 'dequeue', error);
  }
});
