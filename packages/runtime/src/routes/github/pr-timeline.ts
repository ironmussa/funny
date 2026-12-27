/**
 * A pull request's timeline events as GitHub's pull request page shows them:
 * the issue events (labels, mentions, closing, renames, assignees) plus the
 * ones only a pull request has (commits, merge, force-push, review requests,
 * draft / ready, branch deleted).
 *
 * Comments, reviews and review threads are left out: the PR view loads them
 * on their own routes (they can be edited, reacted to and resolved there) and
 * places them among these events by time.
 */

import type { PRTimelineCommitRef, PRTimelineEvent, PRTimelineReviewer } from '@funny/shared';

import { githubGraphQL } from './helpers.js';
import {
  MAX_PAGES,
  SHARED_EVENT_FRAGMENTS,
  SHARED_EVENT_TYPES,
  mapTimelineNode,
  toActor,
  type GqlActor,
  type TimelineNode,
} from './issue-timeline.js';

const PR_EVENT_TYPES = [
  'PULL_REQUEST_COMMIT',
  'MERGED_EVENT',
  'HEAD_REF_FORCE_PUSHED_EVENT',
  'REVIEW_REQUESTED_EVENT',
  'REVIEW_REQUEST_REMOVED_EVENT',
  'READY_FOR_REVIEW_EVENT',
  'CONVERT_TO_DRAFT_EVENT',
  'HEAD_REF_DELETED_EVENT',
];

const ITEM_TYPES = [...SHARED_EVENT_TYPES, ...PR_EVENT_TYPES].join(', ');

const ACTOR = 'actor { __typename login avatarUrl }';
const REVIEWER = `requestedReviewer {
                kind: __typename
                ... on User { login avatarUrl }
                ... on Mannequin { login avatarUrl }
                ... on Bot { __typename login avatarUrl }
                ... on Team { name avatarUrl }
              }`;

const PR_TIMELINE_QUERY = `
  query PRTimeline($owner: String!, $repo: String!, $number: Int!, $after: String) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        timelineItems(first: 100, after: $after, itemTypes: [${ITEM_TYPES}]) {
          pageInfo { hasNextPage endCursor }
          nodes {
            kind: __typename
            ${SHARED_EVENT_FRAGMENTS}
            ... on PullRequestCommit {
              id
              prCommit: commit {
                oid url messageHeadline committedDate
                author { name user { login avatarUrl } }
              }
            }
            ... on MergedEvent { id createdAt ${ACTOR} mergeRefName mergeCommit: commit { oid url } }
            ... on HeadRefForcePushedEvent {
              id createdAt ${ACTOR}
              beforeCommit { oid url }
              afterCommit { oid url }
            }
            ... on ReviewRequestedEvent { id createdAt ${ACTOR} ${REVIEWER} }
            ... on ReviewRequestRemovedEvent { id createdAt ${ACTOR} ${REVIEWER} }
            ... on ReadyForReviewEvent { id createdAt ${ACTOR} }
            ... on ConvertToDraftEvent { id createdAt ${ACTOR} }
            ... on HeadRefDeletedEvent { id createdAt ${ACTOR} headRefName }
          }
        }
      }
    }
  }
`;

interface GqlCommit {
  oid: string;
  url: string;
}

/** One pull request timeline node; which fields are set depends on `__typename`. */
export interface PRTimelineNode extends TimelineNode {
  // PullRequestCommit
  prCommit?: {
    oid: string;
    url: string;
    messageHeadline: string;
    committedDate: string;
    author?: { name?: string | null; user?: GqlActor | null } | null;
  } | null;
  // MergedEvent
  mergeRefName?: string;
  mergeCommit?: GqlCommit | null;
  // HeadRefForcePushedEvent
  beforeCommit?: GqlCommit | null;
  afterCommit?: GqlCommit | null;
  // ReviewRequested / ReviewRequestRemoved
  requestedReviewer?: {
    kind: string;
    login?: string;
    name?: string;
    avatarUrl?: string;
  } | null;
  // HeadRefDeletedEvent
  headRefName?: string;
}

interface PRTimelinePage {
  repository: {
    pullRequest: {
      timelineItems: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: PRTimelineNode[];
      };
    } | null;
  } | null;
}

function toCommitRef(commit: GqlCommit | null | undefined): PRTimelineCommitRef | null {
  return commit?.oid && commit.url ? { sha: commit.oid, url: commit.url } : null;
}

function toReviewer(node: PRTimelineNode['requestedReviewer']): PRTimelineReviewer | null {
  if (!node) return null;
  if (node.kind === 'Team') {
    return node.name ? { login: node.name, avatar_url: node.avatarUrl ?? '', team: true } : null;
  }
  return node.login ? { login: node.login, avatar_url: node.avatarUrl ?? '', team: false } : null;
}

type Base = Pick<PRTimelineEvent, 'id' | 'created_at' | 'actor'>;

function baseOf(node: PRTimelineNode): Base {
  return { id: node.id ?? '', created_at: node.createdAt ?? '', actor: toActor(node.actor) };
}

function mapCommit(node: PRTimelineNode): PRTimelineEvent | null {
  const commit = node.prCommit;
  if (!commit?.oid) return null;
  return {
    id: node.id ?? commit.oid,
    created_at: commit.committedDate,
    actor: toActor(commit.author?.user),
    type: 'committed',
    commit: { sha: commit.oid, url: commit.url, message: commit.messageHeadline },
    authorName: commit.author?.name ?? null,
  };
}

const PR_MAPPERS = new Map<string, (node: PRTimelineNode) => PRTimelineEvent | null>([
  ['PullRequestCommit', mapCommit],
  [
    'MergedEvent',
    (node) => ({
      ...baseOf(node),
      type: 'merged',
      commit: toCommitRef(node.mergeCommit),
      baseRef: node.mergeRefName ?? '',
    }),
  ],
  [
    'HeadRefForcePushedEvent',
    (node) => ({
      ...baseOf(node),
      type: 'head-force-pushed',
      before: toCommitRef(node.beforeCommit),
      after: toCommitRef(node.afterCommit),
    }),
  ],
  [
    'ReviewRequestedEvent',
    (node) => ({
      ...baseOf(node),
      type: 'review-requested',
      reviewer: toReviewer(node.requestedReviewer),
    }),
  ],
  [
    'ReviewRequestRemovedEvent',
    (node) => ({
      ...baseOf(node),
      type: 'review-request-removed',
      reviewer: toReviewer(node.requestedReviewer),
    }),
  ],
  ['ReadyForReviewEvent', (node) => ({ ...baseOf(node), type: 'ready-for-review' })],
  ['ConvertToDraftEvent', (node) => ({ ...baseOf(node), type: 'converted-to-draft' })],
  [
    'HeadRefDeletedEvent',
    (node) => ({ ...baseOf(node), type: 'head-ref-deleted', ref: node.headRefName ?? '' }),
  ],
]);

/** Maps one GraphQL pull request timeline node; `null` for a node funny does not show. */
export function mapPRTimelineNode(node: PRTimelineNode): PRTimelineEvent | null {
  const prMapper = PR_MAPPERS.get(node.kind);
  if (prMapper) return prMapper(node);
  const item = mapTimelineNode(node);
  return item && item.type !== 'comment' ? item : null;
}

/**
 * GitHub records a merge as a merged event AND a closed event at the same
 * moment; its page shows only "merged". The closed event of a merge is dropped.
 */
export function dropMergeCloses(events: PRTimelineEvent[]): PRTimelineEvent[] {
  const mergedAt = new Set(events.flatMap((e) => (e.type === 'merged' ? [e.created_at] : [])));
  if (mergedAt.size === 0) return events;
  return events.filter((e) => e.type !== 'closed' || !mergedAt.has(e.created_at));
}

/**
 * The pull request's timeline events, oldest first; `null` when the
 * repository has no pull request with that number.
 */
export async function fetchPRTimeline(
  repo: { owner: string; repo: string; token: string },
  prNumber: number,
): Promise<PRTimelineEvent[] | null> {
  const events: PRTimelineEvent[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data: PRTimelinePage = await githubGraphQL<PRTimelinePage>(
      PR_TIMELINE_QUERY,
      { owner: repo.owner, repo: repo.repo, number: prNumber, after },
      repo.token,
    );
    const timeline = data?.repository?.pullRequest?.timelineItems;
    if (!timeline) return page === 0 ? null : dropMergeCloses(events);
    for (const node of timeline.nodes) {
      const event = mapPRTimelineNode(node);
      if (event) events.push(event);
    }
    if (!timeline.pageInfo.hasNextPage) break;
    after = timeline.pageInfo.endCursor;
  }
  return dropMergeCloses(events);
}
