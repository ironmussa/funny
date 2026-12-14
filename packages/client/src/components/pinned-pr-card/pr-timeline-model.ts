import type {
  IssueTimelineActor,
  IssueTimelineEvent,
  PRIssueComment,
  PRReview,
  PRReviewThread,
  PRTimelineEvent,
} from '@funny/shared';

/**
 * A pull request's conversation as GitHub's page lists it: comments, reviews,
 * review threads and events in one list by time, with consecutive events of
 * one person folded into a group ("argenisleon mentioned this" over several
 * references, "added bug and enhancement", "added 3 commits"). Pure.
 */

/** Consecutive events of one person this close in time fold into one group. */
const GROUP_WINDOW_MS = 15 * 60_000;

type LabelEvent = Extract<IssueTimelineEvent, { type: 'labeled' | 'unlabeled' }>;
type MentionEvent = Extract<IssueTimelineEvent, { type: 'cross-referenced' }>;
type CommitEvent = Extract<PRTimelineEvent, { type: 'committed' }>;

type LabelsLine = {
  kind: 'labels';
  key: string;
  at: string;
  added: LabelEvent['label'][];
  removed: LabelEvent['label'][];
};
type MentionsLine = { kind: 'mentions'; key: string; at: string; events: MentionEvent[] };

/** One line of an event group: events of one kind side by side, or a single event. */
export type PRTimelineLine =
  | LabelsLine
  | MentionsLine
  | { kind: 'commits'; key: string; at: string; events: CommitEvent[] }
  | { kind: 'event'; key: string; at: string; event: PRTimelineEvent };

export type PRTimelineEntry =
  | { kind: 'comment'; key: string; at: string; comment: PRIssueComment }
  | { kind: 'review'; key: string; at: string; review: PRReview }
  | { kind: 'thread'; key: string; at: string; thread: PRReviewThread }
  | {
      kind: 'events';
      key: string;
      at: string;
      actor: IssueTimelineActor | null;
      /** The git author's name when a commit has no GitHub user. */
      actorName: string | null;
      lines: PRTimelineLine[];
    };

export interface PRTimelineSources {
  events: PRTimelineEvent[];
  comments: PRIssueComment[];
  reviews: PRReview[];
  threads: PRReviewThread[];
}

type Flat =
  | { kind: 'comment'; at: string; comment: PRIssueComment }
  | { kind: 'review'; at: string; review: PRReview }
  | { kind: 'thread'; at: string; thread: PRReviewThread }
  | { kind: 'event'; at: string; event: PRTimelineEvent };

const time = (at: string) => {
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? 0 : ms;
};

/**
 * A review that only answers in its threads (state COMMENTED, no body) says
 * nothing the threads do not: GitHub's page folds it into them.
 */
function showsReview(review: PRReview): boolean {
  return review.state !== 'PENDING' && (review.state !== 'COMMENTED' || !!review.body.trim());
}

function eventAuthorName(event: PRTimelineEvent): string | null {
  return event.type === 'committed' ? event.authorName : null;
}

/** Who an event group belongs to: the GitHub user, else a commit's git author. */
function actorKey(event: PRTimelineEvent): string {
  if (event.actor) return `gh:${event.actor.login}`;
  const name = eventAuthorName(event);
  return name ? `git:${name}` : '';
}

function startLine(event: PRTimelineEvent): PRTimelineLine {
  const at = event.created_at;
  const id = event.id || at;
  switch (event.type) {
    case 'labeled':
      return { kind: 'labels', key: `labels-${id}`, at, added: [event.label], removed: [] };
    case 'unlabeled':
      return { kind: 'labels', key: `labels-${id}`, at, added: [], removed: [event.label] };
    case 'cross-referenced':
      return { kind: 'mentions', key: `mentions-${id}`, at, events: [event] };
    case 'committed':
      return { kind: 'commits', key: `commits-${id}`, at, events: [event] };
    default:
      return { kind: 'event', key: `event-${id}`, at, event };
  }
}

function isLabelEvent(event: PRTimelineEvent): event is LabelEvent {
  return event.type === 'labeled' || event.type === 'unlabeled';
}

function addLabel(line: LabelsLine, event: LabelEvent) {
  const list = event.type === 'labeled' ? line.added : line.removed;
  if (!list.some((l) => l.name === event.label.name)) list.push(event.label);
}

/** A reference mentioned twice is listed once. */
function addMention(line: MentionsLine, event: MentionEvent) {
  if (!line.events.some((e) => e.source.url === event.source.url)) line.events.push(event);
}

/** Adds the event to the line when it is of the line's kind; `false` when it is not. */
function joinLine(line: PRTimelineLine, event: PRTimelineEvent): boolean {
  if (line.kind === 'labels' && isLabelEvent(event)) addLabel(line, event);
  else if (line.kind === 'mentions' && event.type === 'cross-referenced') addMention(line, event);
  else if (line.kind === 'commits' && event.type === 'committed') line.events.push(event);
  else return false;
  line.at = event.created_at;
  return true;
}

/**
 * Folds consecutive events into lines: events of one kind side by side
 * (labels, mentions, commits), any other event on its own line.
 */
export function eventLines(events: PRTimelineEvent[]): PRTimelineLine[] {
  const lines: PRTimelineLine[] = [];
  for (const event of events) {
    const last = lines.at(-1);
    if (!last || !joinLine(last, event)) lines.push(startLine(event));
  }
  return lines;
}

function flatten(sources: PRTimelineSources): Flat[] {
  const flat: Flat[] = [
    ...sources.events.map((event) => ({ kind: 'event' as const, at: event.created_at, event })),
    ...sources.comments.map((comment) => ({
      kind: 'comment' as const,
      at: comment.created_at,
      comment,
    })),
    ...sources.reviews
      .filter(showsReview)
      .map((review) => ({ kind: 'review' as const, at: review.submitted_at, review })),
    ...sources.threads
      .filter((thread) => thread.comments.length > 0)
      .map((thread) => ({ kind: 'thread' as const, at: thread.comments[0].created_at, thread })),
  ];
  // Stable: items at the same moment keep the order above (events first).
  return flat
    .map((item, index) => ({ item, index }))
    .sort((a, b) => time(a.item.at) - time(b.item.at) || a.index - b.index)
    .map(({ item }) => item);
}

/** The pull request's conversation in one list by time, events grouped by person. */
export function buildPRTimeline(
  sources: PRTimelineSources,
  windowMs = GROUP_WINDOW_MS,
): PRTimelineEntry[] {
  const entries: PRTimelineEntry[] = [];
  let group: { key: string; lastAt: number; events: PRTimelineEvent[] } | null = null;

  const closeGroup = () => {
    if (!group) return;
    const first = group.events[0];
    entries.push({
      kind: 'events',
      key: `events-${first.id || first.created_at}-${entries.length}`,
      at: first.created_at,
      actor: first.actor,
      actorName: eventAuthorName(first),
      lines: eventLines(group.events),
    });
    group = null;
  };

  for (const item of flatten(sources)) {
    if (item.kind !== 'event') {
      closeGroup();
      if (item.kind === 'comment') {
        entries.push({ ...item, key: `comment-${item.comment.id}` });
      } else if (item.kind === 'review') {
        entries.push({ ...item, key: `review-${item.review.id}` });
      } else {
        entries.push({ ...item, key: `thread-${item.thread.id}` });
      }
      continue;
    }
    const key = actorKey(item.event);
    const at = time(item.at);
    if (group && group.key === key && at - group.lastAt <= windowMs) {
      group.events.push(item.event);
      group.lastAt = at;
    } else {
      closeGroup();
      group = { key, lastAt: at, events: [item.event] };
    }
  }
  closeGroup();
  return entries;
}
