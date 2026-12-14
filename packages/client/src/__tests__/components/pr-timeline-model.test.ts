import { describe, expect, test } from 'bun:test';

import type {
  IssueTimelineRef,
  PRIssueComment,
  PRReview,
  PRReviewThread,
  PRTimelineEvent,
} from '@funny/shared';

import {
  buildPRTimeline,
  eventLines,
  type PRTimelineSources,
} from '@/components/pinned-pr-card/pr-timeline-model';

const alice = { login: 'alice', avatar_url: 'https://a' };
const bob = { login: 'bob', avatar_url: 'https://b' };
const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes)).toISOString();

function ref(n: number): IssueTimelineRef {
  return {
    kind: 'issue',
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/o/r/issues/${n}`,
    state: 'open',
    repo: 'o/r',
  };
}

function mention(id: string, minute: number, actor = alice, n = 1): PRTimelineEvent {
  return {
    id,
    created_at: at(minute),
    actor,
    type: 'cross-referenced',
    source: ref(n),
    willClose: false,
  };
}

function label(id: string, minute: number, name: string, removed = false): PRTimelineEvent {
  return {
    id,
    created_at: at(minute),
    actor: alice,
    type: removed ? 'unlabeled' : 'labeled',
    label: { name, color: '00ff00' },
  };
}

function comment(id: number, minute: number): PRIssueComment {
  return {
    id,
    author: 'bob',
    author_avatar_url: '',
    author_association: 'MEMBER',
    body: 'hi',
    created_at: at(minute),
    updated_at: at(minute),
    html_url: '',
    reactions: {
      total: 0,
      plus1: 0,
      minus1: 0,
      laugh: 0,
      hooray: 0,
      confused: 0,
      heart: 0,
      rocket: 0,
      eyes: 0,
    },
  };
}

function review(id: number, minute: number, state: PRReview['state'], body = ''): PRReview {
  return {
    id,
    author: 'bob',
    author_avatar_url: '',
    body,
    state,
    submitted_at: at(minute),
    html_url: '',
  };
}

const sources = (partial: Partial<PRTimelineSources>): PRTimelineSources => ({
  events: [],
  comments: [],
  reviews: [],
  threads: [],
  ...partial,
});

describe('buildPRTimeline', () => {
  test('consecutive mentions by one person become one group with one line of refs', () => {
    const entries = buildPRTimeline(
      sources({ events: [mention('m1', 0, alice, 1), mention('m2', 2, alice, 2)] }),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'events', actor: alice });
    if (entries[0].kind !== 'events') throw new Error('expected events');
    expect(entries[0].lines).toHaveLength(1);
    expect(entries[0].lines[0]).toMatchObject({ kind: 'mentions' });
    if (entries[0].lines[0].kind !== 'mentions') throw new Error('expected mentions');
    expect(entries[0].lines[0].events.map((e) => e.id)).toEqual(['m1', 'm2']);
  });

  test('another person, a comment between, or a long pause starts a new group', () => {
    const entries = buildPRTimeline(
      sources({
        events: [
          mention('m1', 0),
          mention('m2', 1, bob, 2),
          mention('m3', 2, bob, 3),
          mention('m4', 5, bob, 4),
          mention('m5', 120, bob, 5),
        ],
        comments: [comment(10, 3)],
      }),
    );
    expect(entries.map((e) => e.kind)).toEqual(['events', 'events', 'comment', 'events', 'events']);
  });

  test('items are listed by time whatever their source', () => {
    const entries = buildPRTimeline(
      sources({
        comments: [comment(1, 10)],
        reviews: [review(2, 5, 'APPROVED')],
        events: [label('l1', 1, 'bug')],
      }),
    );
    expect(entries.map((e) => e.kind)).toEqual(['events', 'review', 'comment']);
  });

  test('a review that only answers in its threads is left to the threads', () => {
    const thread: PRReviewThread = {
      id: 7,
      path: 'a.ts',
      line: 1,
      original_line: 1,
      side: 'RIGHT',
      start_line: null,
      is_resolved: false,
      is_outdated: false,
      comments: [{ ...comment(70, 4) }],
    };
    const entries = buildPRTimeline(
      sources({
        reviews: [review(1, 4, 'COMMENTED'), review(2, 6, 'COMMENTED', 'looks fine')],
        threads: [thread],
      }),
    );
    expect(entries.map((e) => e.key)).toEqual(['thread-7', 'review-2']);
  });

  test('commits without a GitHub user group by their git author name', () => {
    const commit = (id: string, minute: number, name: string): PRTimelineEvent => ({
      id,
      created_at: at(minute),
      actor: null,
      type: 'committed',
      commit: { sha: id, url: '', message: id },
      authorName: name,
    });
    const entries = buildPRTimeline(
      sources({ events: [commit('a', 0, 'Ann'), commit('b', 1, 'Ann'), commit('c', 2, 'Ben')] }),
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ actorName: 'Ann' });
  });
});

describe('eventLines', () => {
  test('label changes in a row become one line of added and removed labels', () => {
    const lines = eventLines([
      label('1', 0, 'bug'),
      label('2', 0, 'enhancement'),
      label('3', 0, 'wip', true),
      label('4', 0, 'bug'),
    ]);
    expect(lines).toEqual([
      {
        kind: 'labels',
        key: 'labels-1',
        at: at(0),
        added: [
          { name: 'bug', color: '00ff00' },
          { name: 'enhancement', color: '00ff00' },
        ],
        removed: [{ name: 'wip', color: '00ff00' }],
      },
    ]);
  });

  test('an event of another kind breaks the line', () => {
    const lines = eventLines([
      mention('m1', 0),
      { id: 'r', created_at: at(1), actor: alice, type: 'reopened' },
      mention('m2', 2, alice, 2),
      mention('m3', 3, alice, 2),
    ]);
    expect(lines.map((l) => l.kind)).toEqual(['mentions', 'event', 'mentions']);
    // The same reference mentioned twice is listed once.
    expect(lines[2].kind === 'mentions' && lines[2].events).toHaveLength(1);
  });
});
