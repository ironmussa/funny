import type { InboxItem, RunTriageStatus } from '@funny/shared';
import { useMemo, useState } from 'react';

import {
  countBy,
  findingsOf,
  hasActiveInboxFilters,
  listedStatus,
  matchesInboxCriteria,
  toggledSet,
  type FilterCounts,
  type InboxStatus,
} from './inbox-filter-logic';

const TRIAGE_STATUSES: RunTriageStatus[] = ['pending', 'reviewed', 'dismissed'];
export const INBOX_STATUSES: InboxStatus[] = [...TRIAGE_STATUSES, 'all'];
/** The run states the inbox lists (archived runs leave it). */
export type InboxRunState = 'running' | 'completed' | 'failed';
export const INBOX_RUN_STATES: InboxRunState[] = ['running', 'completed', 'failed'];

/** One multi-select chip filter: the chosen values (none means "any"). */
function useChipFilter() {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const toggle = (value: string) => setSelected((prev) => toggledSet(prev, value));
  const reset = () => setSelected(new Set());
  return { selected, toggle, reset };
}

/** What each chip would list. Counts follow the scope, not the other filters. */
function useInboxCounts(items: InboxItem[]) {
  const statusCounts = useMemo<FilterCounts>(
    () => ({
      ...countBy(items, (i) => i.run.triageStatus),
      all: items.length,
    }),
    [items],
  );
  const findingsCounts = useMemo(() => countBy(items, findingsOf), [items]);
  const runStateCounts = useMemo(() => countBy(items, (i) => i.run.status), [items]);
  const automationCounts = useMemo(() => countBy(items, (i) => i.automation.id), [items]);
  const automations = useMemo(() => {
    const byId = new Map(items.map((i) => [i.automation.id, i.automation.name]));
    return [...byId].map(([value, label]) => ({ value, label }));
  }, [items]);
  return {
    statusCounts,
    findingsCounts,
    runStateCounts,
    automationCounts,
    automations,
  };
}

/**
 * The inbox's search: a text, one status, and multi-select run state / findings /
 * automation chips (an empty set means "any"). With none of them, `filtered` is
 * the inbox itself, the runs pending review; with any, it looks through every run.
 *
 * `items` are the runs of the project scope, picked in the app toolbar: it is
 * not one of these filters, so resetting them leaves it alone.
 */
export function useInboxFilters(items: InboxItem[]) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<InboxStatus | null>(null);
  const findings = useChipFilter();
  const runState = useChipFilter();
  const automation = useChipFilter();
  const findingsFilter = findings.selected;
  const runStateFilter = runState.selected;
  const automationFilter = automation.selected;

  const needle = search.trim();
  const hasActiveFilters = hasActiveInboxFilters(status, [
    findingsFilter,
    runStateFilter,
    automationFilter,
  ]);
  const narrowed = needle !== '' || hasActiveFilters;

  const filtered = useMemo(() => {
    const criteria = {
      status: listedStatus(status, narrowed),
      findings: findingsFilter,
      runStates: runStateFilter,
      automations: automationFilter,
      needle,
    };
    return items.filter((item) => matchesInboxCriteria(item, criteria));
  }, [items, status, narrowed, findingsFilter, runStateFilter, automationFilter, needle]);

  const counts = useInboxCounts(items);

  /** Picks one status in place of the last; the picked one again takes it off. */
  const toggleStatus = (value: string) => {
    const next = INBOX_STATUSES.find((s) => s === value) ?? null;
    setStatus((prev) => (prev === next ? null : next));
  };

  /** Clears the text and every filter. */
  const reset = () => {
    setSearch('');
    setStatus(null);
    findings.reset();
    runState.reset();
    automation.reset();
  };

  return {
    search,
    setSearch,
    /** The trimmed search text. */
    needle,
    status,
    toggleStatus,
    findingsFilter,
    toggleFindings: findings.toggle,
    runStateFilter,
    toggleRunState: runState.toggle,
    automationFilter,
    toggleAutomation: automation.toggle,
    filtered,
    ...counts,
    /** A text or a filter narrows the list. */
    narrowed,
    reset,
  };
}

export type InboxFilters = ReturnType<typeof useInboxFilters>;
