import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { INBOX_QUERY_KEY, loadInbox } from './loaders';
import { getInboxData } from './store';

/**
 * Keeps where the inbox's issues are in the factory current while the inbox is
 * on screen. The inbox is read whole and an active factory changes often, so a
 * burst of changes is one read, and a hidden inbox reads when it is shown.
 */

export const INBOX_ISSUES_REFRESH_MS = 3_000;

interface InboxIssuesWatch {
  readers: number;
  timer?: ReturnType<typeof setTimeout>;
}

const watchOf = (layer: DataLayer): InboxIssuesWatch =>
  layer.own('automation-inbox-issues', () => {
    const watch: InboxIssuesWatch = { readers: 0 };
    return { value: watch, dispose: () => clearTimeout(watch.timer) };
  });

/** The inbox is on screen until the returned function runs. */
export function watchInboxIssues(layer: DataLayer = getDataLayer()): () => void {
  const watch = watchOf(layer);
  watch.readers += 1;
  return () => {
    watch.readers -= 1;
    if (watch.readers > 0) return;
    clearTimeout(watch.timer);
    watch.timer = undefined;
  };
}

/** The factory runs of a project changed: read the inbox again when it shows issues of it. */
export function refreshInboxIssues(projectId: string, layer: DataLayer = getDataLayer()): void {
  if (layer.disposed) return;
  const watch = watchOf(layer);
  if (watch.readers === 0 || watch.timer !== undefined) return;
  const shown = [...getInboxData(layer).collection.values()].some(
    ({ run, automation }) => run.issues !== undefined && automation.projectId === projectId,
  );
  if (!shown) return;
  watch.timer = setTimeout(() => {
    watch.timer = undefined;
    // An inbox read since the first change of the burst may lack the last one.
    void layer.queryClient.invalidateQueries({ queryKey: INBOX_QUERY_KEY, refetchType: 'none' });
    void loadInbox(layer);
  }, INBOX_ISSUES_REFRESH_MS);
}
