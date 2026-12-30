import type { Thread, ThreadStage } from '@funny/shared';

import { api } from '@/lib/api';
import { metric } from '@/lib/telemetry';
import { isScratch } from '@/lib/thread-variant';

import type { DataLayer } from '../data-layer';
import { unwrapResult } from '../query-client';
import { getDataLayer } from '../runtime';
import {
  clearSource,
  projectSource,
  removeFromSources,
  setSourceMembers,
  stageSource,
  type ThreadSourceKey,
} from './list-meta';
import { getThreadsData, type ThreadsData } from './store';
import { boardStageOf } from './views';

/**
 * Thread list loaders. Each one stamps its request with a fencing sequence,
 * fetches through the layer's QueryClient (concurrent calls for the same
 * list share one request), and applies the page to the collection and the
 * list metadata exactly once, inside the query function.
 *
 * Thread lists are always refetched when asked (`staleTime: 0`), as before
 * the data layer; query-core only de-duplicates calls that are in flight.
 */

const PROJECT_PAGE_SIZE = 50;
const SCRATCH_PAGE_SIZE = 100;

interface Page {
  threads: Thread[];
  total: number;
}

function uniqueIds(threads: readonly Thread[]): string[] {
  return [...new Set(threads.map((t) => t.id))];
}

async function fetchOnce<T>(layer: DataLayer, queryKey: unknown[], run: () => Promise<T>) {
  try {
    return await layer.queryClient.fetchQuery({ queryKey, queryFn: run, staleTime: 0 });
  } catch (error) {
    metric('data.threads.load_failed', 1, { unit: '1', attributes: { list: String(queryKey[1]) } });
    throw error;
  }
}

/** The query key of one project's list (shared by single and batched loads). */
const projectListKey = (projectId: string, includeArchived: boolean) => [
  'threads',
  'project',
  projectId,
  { includeArchived },
];

/** Largest `limit` the server accepts for a project list (`contracts/threads`). */
const PROJECT_REFRESH_MAX = 200;

/**
 * How many rows a refresh of a project's list asks for: every page already
 * loaded, up to the server's cap. A refresh runs on every `agent:result`,
 * focus and reconnect, so asking for page 1 only would collapse the pages
 * loaded on scroll (#186). Archived rows kept by an earlier reload are not
 * part of the non-archived range, so they do not count.
 */
function projectRefreshLimit(data: ThreadsData, projectId: string): number {
  const listed = data.meta.getState().members[projectSource(projectId)] ?? [];
  const active = listed.filter((id) => !data.collection.get(id)?.archived).length;
  const pages = Math.max(1, Math.ceil(active / PROJECT_PAGE_SIZE));
  return Math.min(PROJECT_REFRESH_MAX, pages * PROJECT_PAGE_SIZE);
}

/**
 * Replace the refreshed range of a project's list (the first `limit` rows),
 * in server order. A row the response omits is dropped, except:
 *
 * - rows listed past `limit` (more pages than one refresh can ask for)
 *   are kept after the range: the refresh does not revalidate them.
 * - archived rows: a non-archived reload, or a refresh right after a card
 *   was archived, omits them, and the Kanban "Archived" column keeps its
 *   cards. Consumers that hide archived threads filter them out.
 */
function applyProjectFirstPage(
  data: ThreadsData,
  projectId: string,
  page: Page,
  seq: number,
  limit: number,
) {
  data.upsertFromServer(page.threads, seq);
  const source = projectSource(projectId);
  const newIds = uniqueIds(page.threads);
  const incoming = new Set(newIds);
  const existing = data.meta.getState().members[source] ?? [];
  const preserved = existing.filter(
    (id, index) => !incoming.has(id) && (index >= limit || data.collection.get(id)?.archived),
  );
  setSourceMembers(
    data.meta,
    source,
    preserved.length ? [...newIds, ...preserved] : newIds,
    page.total,
  );
}

export async function loadProjectThreads(
  projectId: string,
  includeArchived = false,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  // An empty projectId would reach listThreads(undefined) and return every
  // thread of the user. Scratch threads load through loadScratchThreads.
  if (!projectId) return;
  const data = getThreadsData(layer);
  await fetchOnce(layer, projectListKey(projectId, includeArchived), async () => {
    const seq = data.beginRequest();
    const limit = projectRefreshLimit(data, projectId);
    const page = await unwrapResult(api.listThreads(projectId, includeArchived, limit));
    applyProjectFirstPage(data, projectId, page, seq, limit);
    return null;
  }).catch(() => undefined);
}

/**
 * Load the lists of several projects with one request (`threads.projectLists`)
 * instead of one per project. Each list is still its own query under the key
 * `loadProjectThreads` uses, so a list already loading is not asked again and
 * a later single load of one of them shares this request while it runs.
 */
export async function loadProjectsThreads(
  projectIds: readonly string[],
  includeArchived = false,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  const data = getThreadsData(layer);
  const wanted = [...new Set(projectIds)].filter(
    (id) =>
      id &&
      layer.queryClient.isFetching({
        queryKey: projectListKey(id, includeArchived),
        exact: true,
      }) === 0,
  );
  if (wanted.length === 0) return;
  if (wanted.length === 1) return loadProjectThreads(wanted[0], includeArchived, layer);

  const seq = data.beginRequest();
  const limits = new Map(wanted.map((id) => [id, projectRefreshLimit(data, id)]));
  let request: Promise<Map<string, Page>> | null = null;
  const pages = () =>
    (request ??= unwrapResult(
      api.listProjectThreadLists(
        wanted.map((projectId) => ({
          projectId,
          limit: limits.get(projectId) ?? PROJECT_PAGE_SIZE,
        })),
        includeArchived,
      ),
    ).then((response) => new Map(response.lists.map((list) => [list.projectId, list]))));

  await Promise.all(
    wanted.map((projectId) =>
      fetchOnce(layer, projectListKey(projectId, includeArchived), async () => {
        const page = (await pages()).get(projectId);
        if (page) {
          applyProjectFirstPage(
            data,
            projectId,
            page,
            seq,
            limits.get(projectId) ?? PROJECT_PAGE_SIZE,
          );
        }
        return null;
      }).catch(() => undefined),
    ),
  );
}

/** Append the next page of a project's list. Offset = rows already listed. */
export async function loadMoreProjectThreads(
  projectId: string,
  includeArchived = false,
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  if (!projectId) return;
  const data = getThreadsData(layer);
  const source = projectSource(projectId);
  const offset = data.meta.getState().members[source]?.length ?? 0;
  await fetchOnce(
    layer,
    ['threads', 'project-page', projectId, { includeArchived, offset }],
    async () => {
      const seq = data.beginRequest();
      const page = await unwrapResult(
        api.listThreads(projectId, includeArchived, PROJECT_PAGE_SIZE, offset),
      );
      data.upsertFromServer(page.threads, seq);
      const existing = data.meta.getState().members[source] ?? [];
      const known = new Set(existing);
      const appended = uniqueIds(page.threads).filter((id) => !known.has(id));
      setSourceMembers(data.meta, source, [...existing, ...appended], page.total);
      return null;
    },
  ).catch(() => undefined);
}

/**
 * Load the next page of a kanban column: the threads of `projectIds` in
 * `stage`. Resolves to false when the request failed.
 *
 * The offset counts the column's rows that are still in the stage, since the
 * server's list lost the ones that moved out. New threads on the server push
 * rows down, so a page may bring only known ones: it then reads on until it
 * finds a new row or the end.
 */
export async function loadMoreStageThreads(
  projectIds: readonly string[],
  stage: ThreadStage,
  layer: DataLayer = getDataLayer(),
): Promise<boolean> {
  if (projectIds.length === 0) return true;
  const data = getThreadsData(layer);
  const source = stageSource(projectIds, stage);
  const membersNow = () => data.meta.getState().members[source] ?? [];
  const inStage = (id: string) => {
    const row = data.collection.get(id);
    return !!row && boardStageOf(row) === stage;
  };
  return fetchOnce(layer, ['threads', 'stage-page', source], async () => {
    let offset = membersNow().filter(inStage).length;
    for (;;) {
      const seq = data.beginRequest();
      const page = await unwrapResult(
        api.listStageThreads([...projectIds], stage, PROJECT_PAGE_SIZE, offset),
      );
      data.upsertFromServer(page.threads, seq);
      const existing = membersNow();
      const known = new Set(existing);
      const ids = [...existing, ...uniqueIds(page.threads).filter((id) => !known.has(id))];
      offset += page.threads.length;
      const atEnd = page.threads.length === 0 || offset >= page.total;
      // At the end the total is what is listed, so rows that moved out of the
      // stage cannot leave the column asking for more forever.
      const total = atEnd ? ids.length : Math.max(page.total, ids.length + 1);
      setSourceMembers(data.meta, source, ids, total);
      if (atEnd || ids.length > existing.length) return true;
    }
  }).catch(() => false);
}

/** How many of the last changed threads a tab reads when it comes back. */
export const RECENT_REFRESH_LIMIT = 10;

/**
 * Refresh the last changed threads, of every project, with one request
 * instead of one list per project. Known rows are updated in place. A thread
 * the client has not loaded, in a list it has, is new to that list (created
 * while away), so that one list is reloaded.
 */
export async function refreshRecentThreads(layer: DataLayer = getDataLayer()): Promise<void> {
  const data = getThreadsData(layer);
  const seq = data.beginRequest();
  const result = await api.listRecentThreads(RECENT_REFRESH_LIMIT);
  if (result.isErr()) {
    metric('data.threads.load_failed', 1, { unit: '1', attributes: { list: 'recent' } });
    return;
  }
  const { threads } = result.value;

  const members = data.meta.getState().members;
  const known = threads.filter((thread) => data.collection.get(thread.id));
  data.upsertFromServer(known, seq);

  const projects = new Set<string>();
  let scratch = false;
  for (const thread of threads) {
    if (data.collection.get(thread.id)) continue;
    if (isScratch(thread)) scratch ||= !!members.scratch;
    else if (members[projectSource(thread.projectId)]) projects.add(thread.projectId);
  }
  await Promise.all([
    ...[...projects].map((projectId) => loadProjectThreads(projectId, false, layer)),
    scratch ? loadScratchThreads(layer) : Promise.resolve(),
  ]);
}

async function loadWholeSource(
  layer: DataLayer,
  source: ThreadSourceKey,
  request: () => Promise<{ threads: Thread[]; total?: number }>,
): Promise<void> {
  const data = getThreadsData(layer);
  await fetchOnce(layer, ['threads', source], async () => {
    const seq = data.beginRequest();
    const page = await request();
    data.upsertFromServer(page.threads, seq);
    setSourceMembers(data.meta, source, uniqueIds(page.threads), page.total ?? page.threads.length);
    return null;
  }).catch(() => undefined);
}

export function loadScratchThreads(layer: DataLayer = getDataLayer()): Promise<void> {
  return loadWholeSource(layer, 'scratch', () =>
    unwrapResult(api.listScratchThreads(SCRATCH_PAGE_SIZE)),
  );
}

export function loadSharedThreads(layer: DataLayer = getDataLayer()): Promise<void> {
  return loadWholeSource(layer, 'shared', () => unwrapResult(api.listSharedWithMe()));
}

/**
 * Show the rows a thread search found on the server (`search` source), in
 * the server's order. A row already in the collection is kept as it is: the
 * search answer carries no list extras (last assistant message, comment
 * count), so it must not replace a row a list loaded.
 */
export function showThreadSearchResults(
  threads: readonly Thread[],
  startedSeq: number,
  layer: DataLayer = getDataLayer(),
): void {
  const data = getThreadsData(layer);
  const unknown = threads.filter((t) => !data.getSynced(t.id));
  if (unknown.length > 0) data.upsertFromServer(unknown, startedSeq);
  const ids = uniqueIds(threads);
  setSourceMembers(data.meta, 'search', ids, ids.length);
}

/** Forget the search results (no search open, or it was cleared). */
export function clearThreadSearchResults(layer: DataLayer = getDataLayer()): void {
  clearSource(getThreadsData(layer).meta, 'search');
}

/** Put a freshly created scratch thread at the front of the scratch list. */
export function addScratchThread(thread: Thread, layer: DataLayer = getDataLayer()): void {
  const data = getThreadsData(layer);
  const { members, totals } = data.meta.getState();
  const ids = members.scratch ?? [];
  // De-dupe against WS-vs-API ordering races.
  if (ids.includes(thread.id)) return;
  data.upsertFresh([thread]);
  setSourceMembers(data.meta, 'scratch', [thread.id, ...ids], (totals.scratch ?? 0) + 1);
}

/** Stamp a detail request (e.g. `getThread`) that starts now, for write fencing. */
export function beginThreadRequest(layer: DataLayer = getDataLayer()): number {
  return getThreadsData(layer).beginRequest();
}

/**
 * Merge row fields from a thread detail response stamped by
 * `beginThreadRequest()`. Only updates a row that is already listed: a detail
 * response alone never adds a thread to a list.
 */
export function applyThreadDetail(
  threadId: string,
  fields: Partial<Thread>,
  startedSeq: number,
  layer: DataLayer = getDataLayer(),
): void {
  const data = getThreadsData(layer);
  const prev = data.getSynced(threadId);
  if (!prev) return;
  data.upsertFromServer([{ ...prev, ...fields }], startedSeq);
}

/** Detail-response fields that belong to the loaded conversation, not to the thread row. */
const DETAIL_PAYLOAD_KEYS = new Set([
  'messages',
  'hasMore',
  'hasMoreAfter',
  'total',
  'windowStart',
  'initInfo',
  'lastUserMessage',
  'leadingUserMessage',
  'queuedCount',
  'queuedNextMessage',
  'queuePaused',
  'waitingReason',
  'pendingPermission',
  'pendingPermissionRequest',
  'permissionApprovalCapability',
  'permissionRecoveryReason',
]);

/** The thread row part of a detail response (`api.getThread`). */
function threadRowOfDetail(detail: Thread): Thread {
  // SAFETY: the result keeps every field of `detail` (a Thread) except the
  // detail payload keys, none of which is a Thread field.
  return Object.fromEntries(
    Object.entries(detail).filter(([key]) => !DETAIL_PAYLOAD_KEYS.has(key)),
  ) as Thread;
}

/**
 * Make sure an opened thread has a row: the detail view reads row fields
 * (status, title, …) only from the collection. A thread opened by URL can be
 * outside every loaded list; its row is added without joining a list.
 *
 * A held row wins over the detail, which may come from a prefetch cache and
 * be older than the row's list or realtime updates; the detail only fills in
 * fields the row lacks.
 */
export function adoptThreadDetail(detail: Thread, layer: DataLayer = getDataLayer()): void {
  const data = getThreadsData(layer);
  const row = threadRowOfDetail(detail);
  if (!data.getSynced(row.id)) {
    data.upsertFresh([row]);
    return;
  }
  data.patchSynced(row.id, (prev) => {
    const missing = Object.entries(row).filter(
      // SAFETY: `key` comes from Object.entries(row), and row is a Thread.
      ([key, value]) => value !== undefined && prev[key as keyof Thread] === undefined,
    );
    return missing.length > 0 ? { ...prev, ...Object.fromEntries(missing) } : prev;
  });
}

/** Drop a project's list and its rows (project deleted or closed). */
export function dropProjectThreads(projectId: string, layer: DataLayer = getDataLayer()): void {
  const data = getThreadsData(layer);
  const source = projectSource(projectId);
  const ids = data.meta.getState().members[source];
  if (!ids) return;
  data.removeRows(ids);
  clearSource(data.meta, source);
}

/** Remove a thread everywhere without calling the server (deleted elsewhere, share revoked). */
export function removeThreadLocally(threadId: string, layer: DataLayer = getDataLayer()): void {
  const data = getThreadsData(layer);
  data.removeRows([threadId]);
  removeFromSources(data.meta, threadId);
}

/**
 * Show a thread the client is creating under the id it chose (openspec
 * `optimistic-thread-create`): its row, at the front of its project's (or the
 * scratch) list when that list is loaded. Never persisted; the server's row
 * replaces it through `confirmCreatedThreadRow`, a failed create removes it
 * with `removeThreadLocally`.
 */
export function insertOptimisticThread(thread: Thread, layer: DataLayer = getDataLayer()): void {
  const data = getThreadsData(layer);
  data.upsertFresh([thread]);
  const source = isScratch(thread) ? 'scratch' : projectSource(thread.projectId);
  const { members, totals } = data.meta.getState();
  const ids = members[source];
  if (!ids || ids.includes(thread.id)) return;
  setSourceMembers(data.meta, source, [thread.id, ...ids], (totals[source] ?? 0) + 1);
}

/** Replace an optimistic row with the thread the server created (its fields win). */
export function confirmCreatedThreadRow(thread: Thread, layer: DataLayer = getDataLayer()): void {
  getThreadsData(layer).upsertFresh([threadRowOfDetail(thread)]);
}
