import type { InboxItem, RunTriageStatus } from '@funny/shared';
import { includesSearchText } from '@funny/shared/lib/text-search';

import type { InboxSort } from '@/stores/inbox-sort-store';

/** The status the inbox lists: one triage status, or every run. */
export type InboxStatus = RunTriageStatus | 'all';
type FindingsValue = 'with' | 'without';

/** How many runs carry each filter value, as the filter chips show it. */
export type FilterCounts = Record<string, number>;

export function countBy<T>(items: T[], key: (item: T) => string) {
  const counts: FilterCounts = {};
  for (const item of items) {
    const k = key(item);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

/** The project a run belongs to: its thread's, or its automation's when it has none. */
export const projectIdOf = (item: InboxItem) => item.thread?.projectId ?? item.automation.projectId;

export const findingsOf = (item: InboxItem): FindingsValue =>
  item.run.hasFindings ? 'with' : 'without';

/** A copy of `set` with `value` added, or removed when it was there. */
export function toggledSet(set: ReadonlySet<string>, value: string): Set<string> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

/** What the inbox search is narrowed by. An empty chip set means "any". */
export interface InboxCriteria {
  status: InboxStatus;
  findings: ReadonlySet<string>;
  runStates: ReadonlySet<string>;
  automations: ReadonlySet<string>;
  /** The trimmed search text; empty matches every run. */
  needle: string;
}

const inChips = (chips: ReadonlySet<string>, value: string) => chips.size === 0 || chips.has(value);

const matchesStatus = (item: InboxItem, status: InboxStatus) =>
  status === 'all' || item.run.triageStatus === status;

const matchesChips = (item: InboxItem, criteria: InboxCriteria) =>
  inChips(criteria.findings, findingsOf(item)) &&
  inChips(criteria.runStates, item.run.status) &&
  inChips(criteria.automations, item.automation.id);

const matchesSearch = (item: InboxItem, needle: string) =>
  !needle ||
  includesSearchText(item.automation.name, needle) ||
  includesSearchText(item.thread?.title ?? '', needle);

export const matchesInboxCriteria = (item: InboxItem, criteria: InboxCriteria) =>
  matchesStatus(item, criteria.status) &&
  matchesChips(item, criteria) &&
  matchesSearch(item, criteria.needle);

/** `items`, which come most recent first, in the order of `sort`. */
export function sortInbox(items: InboxItem[], sort: InboxSort): InboxItem[] {
  if (sort === 'newest') return items;
  if (sort === 'oldest') return items.toReversed();
  return items.toSorted((a, b) => a.automation.name.localeCompare(b.automation.name));
}

/** Whether an inbox filter other than the search text narrows the list (what "reset" clears). */
export function hasActiveInboxFilters(status: InboxStatus | null, chipSets: ReadonlySet<string>[]) {
  return status !== null || chipSets.some((chips) => chips.size > 0);
}

/**
 * The status listed when the user picked none: the inbox shows the runs still to
 * review, and a search or another filter looks through every run.
 */
export function listedStatus(status: InboxStatus | null, narrowed: boolean): InboxStatus {
  return status ?? (narrowed ? 'all' : 'pending');
}
