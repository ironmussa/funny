import type { Automation, AutomationRun } from '@funny/shared';
import type { RepoAutomation, RepoAutomations } from '@funny/shared/contracts/automations';
import { eq } from '@tanstack/db';
import { useLiveQuery } from '@tanstack/react-db';
import { useMemo } from 'react';

import { useDataLayer, useDataQueries, useDataQuery } from '../hooks';
import { liveQueryKey } from '../live-query-key';
import { repoAutomationsQuery } from './repository';
import { runItemQuery } from './run-item';
import {
  compareAutomations,
  compareInbox,
  compareRuns,
  getAutomationsData,
  getInboxData,
  getRunsData,
  type InboxRow,
} from './store';

/** React reads of automations, run history and the inbox (live queries). */

const NONE: never[] = [];

/** The caller's automations in every project, in list order. */
export function useAllAutomations(): Automation[] {
  const data = getAutomationsData(useDataLayer());
  const { data: rows } = useLiveQuery({
    queryKey: liveQueryKey('automations:useAllAutomations', data.collection),
    query: (q) => q.from({ a: data.collection }),
  });
  return useMemo(() => {
    if (!rows || rows.length === 0) return NONE;
    return rows.map((row) => data.fromRow(row)).sort(compareAutomations(data));
  }, [rows, data]);
}

/** One project's automations, newest created first, then server order. */
export function useProjectAutomations(projectId: string | null | undefined): Automation[] {
  const data = getAutomationsData(useDataLayer());
  const id = projectId ?? '';
  const { data: rows } = useLiveQuery({
    queryKey: liveQueryKey('automations:useProjectAutomations', data.collection, id),
    query: (q) => q.from({ a: data.collection }).where(({ a }) => eq(a.projectId, id)),
  });
  return useMemo(() => {
    if (!rows || rows.length === 0) return NONE;
    return rows.map((row) => data.fromRow(row)).sort(compareAutomations(data));
  }, [rows, data]);
}

/** What the project's repository defines; `undefined` while loading. */
export function useRepoAutomations(projectId: string): RepoAutomations | undefined {
  return useDataQuery(repoAutomationsQuery(projectId)).data;
}

/**
 * What the repositories of `projectIds` define, by project, and `outside`: the
 * caller's `automations` those lists do not show, so a screen with both shows
 * each one once. While a project's list is being read its automations are left
 * out of `outside`; if it cannot be read they stay.
 */
export function useWithRepoAutomations(automations: Automation[], projectIds: readonly string[]) {
  const results = useDataQueries(projectIds.map(repoAutomationsQuery));
  return useMemo(() => {
    const byProject = new Map(projectIds.map((id, index) => [id, results[index]]));
    const outside = automations.filter((a) => {
      const read = byProject.get(a.projectId);
      if (a.source !== 'repo' || !read) return true;
      if (read.isPending || read.isFetching) return false;
      return !read.data?.automations.some((defined) => defined.automationId === a.id);
    });
    const definedIn = (projectId: string): RepoAutomation[] =>
      byProject.get(projectId)?.data?.automations ?? NONE;
    return { outside, definedIn, reading: results.some((read) => read.isPending) };
  }, [automations, projectIds, results]);
}

/** One automation's runs, newest first. */
export function useAutomationRuns(automationId: string | null | undefined): AutomationRun[] {
  const data = getRunsData(useDataLayer());
  const id = automationId ?? '';
  const { data: rows } = useLiveQuery({
    queryKey: liveQueryKey('automations:useAutomationRuns', data.collection, id),
    query: (q) => q.from({ run: data.collection }).where(({ run }) => eq(run.automationId, id)),
  });
  return useMemo(() => {
    if (!rows || rows.length === 0) return NONE;
    return rows.map((row) => data.fromRow(row)).sort(compareRuns);
  }, [rows, data]);
}

/** The inbox row of the run that started a thread; `undefined` when none did, or the inbox is not loaded. */
export function useThreadAutomationItem(threadId: string | undefined): InboxRow | undefined {
  const data = getInboxData(useDataLayer());
  const id = threadId ?? '';
  const { data: rows } = useLiveQuery({
    queryKey: liveQueryKey('automations:useThreadAutomationRun', data.collection, id),
    query: (q) => q.from({ item: data.collection }).where(({ item }) => eq(item.run.threadId, id)),
  });
  return rows?.[0] && data.fromRow(rows[0]);
}

/** The automation run that started a thread, as `useThreadAutomationItem`. */
export function useThreadAutomationRun(threadId: string | undefined): AutomationRun | undefined {
  return useThreadAutomationItem(threadId)?.run;
}

/** One run: from the inbox, or asked for when the inbox does not list it. */
export function useAutomationRunItem(runId: string) {
  const listed = useAutomationInbox().inbox.find(({ run }) => run.id === runId);
  const asked = useDataQuery({ ...runItemQuery(runId), enabled: !listed });
  return { item: listed ?? asked.data, loading: !listed && asked.isPending };
}

/** The inbox, most recent first, and how many finished items await triage. */
export function useAutomationInbox(): { inbox: InboxRow[]; pendingCount: number } {
  const data = getInboxData(useDataLayer());
  const { data: rows } = useLiveQuery({
    queryKey: liveQueryKey('automations:useAutomationInbox', data.collection),
    query: (q) => q.from({ item: data.collection }),
  });
  return useMemo(() => {
    if (!rows || rows.length === 0) return { inbox: NONE, pendingCount: 0 };
    const inbox = rows.map((row) => data.fromRow(row)).sort(compareInbox);
    const pendingCount = inbox.filter(
      (item) => item.run.triageStatus === 'pending' && item.run.status !== 'running',
    ).length;
    return { inbox, pendingCount };
  }, [rows, data]);
}
