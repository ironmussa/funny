import { describe, expect, test } from 'bun:test';

import type { PRTimelineEvent } from '@funny/shared';

import { dropMergeCloses, mapPRTimelineNode } from '../../routes/github/pr-timeline.js';

const actor = { login: 'argenisleon', avatarUrl: 'https://a/1' };
const mappedActor = { login: 'argenisleon', avatar_url: 'https://a/1' };
const at = '2026-01-01T00:00:00Z';

describe('mapPRTimelineNode', () => {
  test('maps a commit to its GitHub author, at its commit date', () => {
    expect(
      mapPRTimelineNode({
        kind: 'PullRequestCommit',
        id: 'C1',
        prCommit: {
          oid: 'abcdef1234567',
          url: 'https://github.com/o/r/commit/abcdef1',
          messageHeadline: 'fix: a thing',
          committedDate: at,
          author: { name: 'Argenis', user: actor },
        },
      }),
    ).toEqual({
      id: 'C1',
      created_at: at,
      actor: mappedActor,
      type: 'committed',
      commit: {
        sha: 'abcdef1234567',
        url: 'https://github.com/o/r/commit/abcdef1',
        message: 'fix: a thing',
      },
      authorName: 'Argenis',
    });
  });

  test('a commit without a GitHub user keeps the git author name', () => {
    const event = mapPRTimelineNode({
      kind: 'PullRequestCommit',
      id: 'C2',
      prCommit: {
        oid: 'abc',
        url: 'u',
        messageHeadline: 'm',
        committedDate: at,
        author: { name: 'Someone', user: null },
      },
    });
    expect(event).toMatchObject({ actor: null, authorName: 'Someone' });
  });

  test('maps a merge with its commit and base branch', () => {
    expect(
      mapPRTimelineNode({
        kind: 'MergedEvent',
        id: 'M1',
        createdAt: at,
        actor,
        mergeRefName: 'master',
        mergeCommit: { oid: 'ffff', url: 'https://c' },
      }),
    ).toEqual({
      id: 'M1',
      created_at: at,
      actor: mappedActor,
      type: 'merged',
      commit: { sha: 'ffff', url: 'https://c' },
      baseRef: 'master',
    });
  });

  test('maps a team review request', () => {
    expect(
      mapPRTimelineNode({
        kind: 'ReviewRequestedEvent',
        id: 'R1',
        createdAt: at,
        actor,
        requestedReviewer: { kind: 'Team', name: 'core', avatarUrl: 'https://t' },
      }),
    ).toMatchObject({
      type: 'review-requested',
      reviewer: { login: 'core', avatar_url: 'https://t', team: true },
    });
  });

  test('maps a force-push', () => {
    expect(
      mapPRTimelineNode({
        kind: 'HeadRefForcePushedEvent',
        id: 'F1',
        createdAt: at,
        actor,
        beforeCommit: { oid: 'a1', url: 'https://a1' },
        afterCommit: { oid: 'b2', url: 'https://b2' },
      }),
    ).toMatchObject({
      type: 'head-force-pushed',
      before: { sha: 'a1' },
      after: { sha: 'b2' },
    });
  });

  test('keeps the issue events (labels)', () => {
    expect(
      mapPRTimelineNode({
        kind: 'LabeledEvent',
        id: 'L1',
        createdAt: at,
        actor,
        label: { name: 'bug', color: 'ff0000' },
      }),
    ).toMatchObject({ type: 'labeled', label: { name: 'bug' } });
  });

  test('drops comments and unknown nodes', () => {
    expect(mapPRTimelineNode({ kind: 'IssueComment', databaseId: 1, body: 'x' })).toBeNull();
    expect(mapPRTimelineNode({ kind: 'SomethingNew', id: 'x' })).toBeNull();
  });
});

describe('dropMergeCloses', () => {
  const base = { actor: mappedActor };
  test('drops the closed event GitHub records with a merge', () => {
    const events: PRTimelineEvent[] = [
      { ...base, id: 'M', created_at: at, type: 'merged', commit: null, baseRef: 'main' },
      { ...base, id: 'C', created_at: at, type: 'closed', stateReason: null, closer: null },
      {
        ...base,
        id: 'C2',
        created_at: '2026-01-02T00:00:00Z',
        type: 'closed',
        stateReason: null,
        closer: null,
      },
    ];
    expect(dropMergeCloses(events).map((e) => e.id)).toEqual(['M', 'C2']);
  });
});
