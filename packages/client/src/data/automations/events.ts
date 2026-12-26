import type { AutomationRun, RunTriageStatus, WSAutomationRunCompletedData } from '@funny/shared';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { readThreadRow } from '../threads/read';
import { loadAutomationRuns, loadInbox } from './loaders';
import { getAutomationsData, getInboxData, getRunsData } from './store';

/**
 * `automation:run_*` realtime events as synced writes into the loaded
 * automation collections, instead of reloading the whole inbox each time.
 */

/** Put the run in the inbox, from the rows we have or by asking the server. */
function showInInbox(run: AutomationRun, layer: DataLayer): void {
  const automation = getAutomationsData(layer).getSynced(run.automationId);
  const thread = run.threadId ? readThreadRow(run.threadId, layer) : undefined;
  if (!automation || (run.threadId && !thread)) {
    void loadInbox(layer);
    return;
  }
  getInboxData(layer).upsert([{ id: run.id, run, automation, thread }]);
}

/**
 * A run with a check starts twice: `checking`, without a thread, and `running`
 * once its agent starts. While it checks it is only in the run history.
 */
export function handleRunStarted(
  data: { automationId: string; runId: string; threadId: string; checking?: boolean },
  layer: DataLayer = getDataLayer(),
): void {
  const runs = getRunsData(layer);
  const known = runs.getSynced(data.runId);
  const run: AutomationRun = {
    id: data.runId,
    automationId: data.automationId,
    threadId: data.threadId || undefined,
    status: data.checking ? 'checking' : 'running',
    triageStatus: 'pending',
    startedAt: known?.startedAt ?? new Date().toISOString(),
  };
  // A run history that is not loaded is fetched whole when opened.
  const isNews = !known || known.status === 'checking';
  if (runs.loadedFor.has(data.automationId) && isNews) runs.upsert([run]);

  // The inbox lists running runs too, with their state.
  if (data.checking || getInboxData(layer).getSynced(data.runId)) return;
  showInInbox(run, layer);
}

export function handleRunCompleted(
  data: WSAutomationRunCompletedData & { threadId: string },
  layer: DataLayer = getDataLayer(),
): void {
  const done = {
    status: data.status,
    hasFindings: data.hasFindings,
    summary: data.summary,
    completedAt: new Date().toISOString(),
  } satisfies Partial<AutomationRun>;
  const runs = getRunsData(layer);
  const known = runs.getSynced(data.runId);
  const run: AutomationRun = {
    id: data.runId,
    automationId: data.automationId,
    threadId: data.threadId || undefined,
    triageStatus: 'pending',
    startedAt: known?.startedAt ?? done.completedAt,
    ...known,
    ...done,
  };
  if (known || runs.loadedFor.has(data.automationId)) runs.upsert([run]);
  // The event says how it ended, not which issues it opened.
  const opensIssues = getAutomationsData(layer).getSynced(data.automationId)?.issues !== undefined;
  if (opensIssues && runs.loadedFor.has(data.automationId)) {
    void loadAutomationRuns(data.automationId, layer);
  }

  const inbox = getInboxData(layer);
  if (inbox.patch(data.runId, (row) => ({ ...row, run: { ...row.run, ...done } }))) {
    if (inbox.getSynced(data.runId)?.automation.issues) void loadInbox(layer);
    return;
  }
  // Its check found nothing new: there is nothing to review.
  if (data.status === 'completed' && !data.threadId) return;
  showInInbox(run, layer);
}

export function handleRunUpdated(
  data: { runId: string; triageStatus?: string; status?: string },
  layer: DataLayer = getDataLayer(),
): void {
  const changes: Partial<AutomationRun> = {};
  if (data.triageStatus) {
    // SAFETY: run_updated carries a run row's own triageStatus value;
    // WSAutomationRunUpdatedData only types it as a plain string.
    changes.triageStatus = data.triageStatus as RunTriageStatus;
  }
  if (data.status) {
    // SAFETY: run_updated carries a run row's own status value;
    // WSAutomationRunUpdatedData only types it as a plain string.
    changes.status = data.status as AutomationRun['status'];
  }
  getRunsData(layer).patch(data.runId, (r) => ({ ...r, ...changes }));
  const inbox = getInboxData(layer);
  // The inbox holds running, completed and failed runs.
  if (changes.status === 'archived') inbox.remove([data.runId]);
  else inbox.patch(data.runId, (row) => ({ ...row, run: { ...row.run, ...changes } }));
}
