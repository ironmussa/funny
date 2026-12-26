import type { Automation, AutomationRun } from '@funny/shared';
import type { RepoAutomations } from '@funny/shared/contracts/automations';
import { eq } from '@tanstack/db';
import { useLiveQuery } from '@tanstack/react-db';
import { useMemo } from 'react';

import { useDataLayer, useDataQuery } from '../hooks';
import { liveQueryKey } from '../live-query-key';
import { repoAutomationsQuery } from './repository';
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
 * The caller's automations that the repository's list of `projectId` does not
 * show, so a screen with both lists shows each one once. While that list is
 * being read its automations are left out; if it cannot be read they stay.
 * Without a project there is no such list, and all of them are kept.
 */
export function useAutomationsOutsideRepository(
  automations: Automation[],
  projectId: string | null,
): Automation[] {
  const { data, isFetching } = useDataQuery({
    ...repoAutomationsQuery(projectId ?? ''),
    enabled: projectId !== null,
  });
  return useMemo(() => {
    if (projectId === null) return automations;
    const listed = new Set(data?.automations.map((defined) => defined.automationId));
    return automations.filter((a) => a.source !== 'repo' || !(isFetching || listed.has(a.id)));
  }, [automations, projectId, data, isFetching]);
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
