/** `agent:result`, and the toast that reports how the run ended. */

import type { MessageRole, Thread, ThreadStatus } from '@funny/shared';
import { createElement } from 'react';

import { showLatestInGrid } from '@/components/live-columns/latest-message-request';
import { ThreadTitle } from '@/components/thread/ThreadTitle';
import { toast } from '@/components/ui/toast';
import { readProject } from '@/data/projects/read';
import { readThreadIndex, readThreadRow } from '@/data/threads/read';
import i18n from '@/i18n/config';
import { isThreadFocused } from '@/lib/thread-focus';
import { isFactoryThread, isScratch } from '@/lib/thread-variant';

import { settlePreSendState } from '../optimistic-run-state';
import {
  invalidateThreadData,
  transitionThreadStatus,
  wsEventToMachineEvent,
} from '../thread-machine-bridge';
import * as mutations from '../thread-mutations';
import { useThreadReadStore } from '../thread-read-store';
import { getNavigate, getProjectIdForThread } from '../thread-store-internals';
import { appendLiveMessages } from '../thread-store-messages';
import {
  dequeuedUserAlreadyShownInTurn,
  hasAssistantContentAfterLastUser,
  buildDequeuedUserMessage,
  pendingDequeuedMessages,
  resultTextToAssistantMessage,
  trailingAssistantScaffoldStart,
} from './dequeued-messages';
import {
  isHydrated,
  maybeBuffer,
  patchSidebarLastAssistant,
  patchSidebarThread,
  scheduleProjectRefresh,
  terminalTimestamps,
  wsLog,
  type Get,
  type Set,
} from './shared';

// ── Result ──────────────────────────────────────────────────────

/** Whether an `agent:result` changes any sidebar-visible field of the row. */
function resultChangesRow(
  t: Thread,
  nextStatus: ThreadStatus,
  data: any,
  statusTimestamps: Partial<Thread>,
): boolean {
  if (nextStatus !== t.status || Object.keys(statusTimestamps).length > 0) return true;
  if (data.cost !== undefined && data.cost !== t.cost) return true;
  return Boolean(data.stage) && data.stage !== t.stage;
}

/** The row after an `agent:result`; the same reference when nothing changed. */
function applyResultToRow(t: Thread, nextStatus: ThreadStatus, data: any): Thread {
  const statusTimestamps = terminalTimestamps(nextStatus);
  if (!resultChangesRow(t, nextStatus, data, statusTimestamps)) return t;
  return {
    ...t,
    status: nextStatus,
    cost: data.cost ?? t.cost,
    ...statusTimestamps,
    stage: data.stage ? data.stage : t.stage,
  };
}

const TERMINAL_READ_STATUSES = new Set<ThreadStatus>([
  'completed',
  'failed',
  'stopped',
  'interrupted',
]);

function applyThreadPayloadResult<T extends Thread>(
  t: T,
  machineEvent: NonNullable<ReturnType<typeof wsEventToMachineEvent>>,
  serverStatus: ThreadStatus,
  data: any,
  threadId: string,
): T {
  const newStatus = transitionThreadStatus(threadId, machineEvent, t.status, data.cost ?? t.cost);
  const finalStatus = newStatus !== t.status ? newStatus : serverStatus;
  if (finalStatus === 'waiting') {
    if (!data.waitingReason) {
      wsLog.warn(
        'BUG-HUNT: agent:result waiting but NO waitingReason — will show generic WaitingActions instead of question/plan card',
        { threadId },
      );
    }
    return {
      ...t,
      status: finalStatus,
      cost: data.cost ?? t.cost,
      waitingReason: data.waitingReason,
      pendingPermission: data.permissionRequest,
      stage: data.stage ? data.stage : t.stage,
    };
  }
  return {
    ...t,
    status: finalStatus,
    cost: data.cost ?? t.cost,
    ...terminalTimestamps(finalStatus),
    waitingReason: undefined,
    pendingPermission: undefined,
    resultInfo: {
      // SAFETY: machineEvent is non-null only for a completed / failed / waiting result, and
      // waiting returned above; COMPLETE and FAIL only move to 'completed' or 'failed', and an
      // unchanged status falls back to the server's, so finalStatus is one of those two.
      status: finalStatus as 'completed' | 'failed',
      cost: data.cost ?? t.cost,
      duration: data.duration ?? 0,
      error: data.error,
    },
    stage: data.stage ? data.stage : t.stage,
  };
}

function flushOrphanedDequeuedMessage(get: Get, set: Set, threadId: string): void {
  const orphaned = pendingDequeuedMessages.get(threadId);
  if (!orphaned) return;
  pendingDequeuedMessages.delete(threadId);
  if (!isHydrated(get(), threadId)) return;
  set((s) =>
    mutations.applyThreadDataPatch(s, threadId, (t) => {
      if (dequeuedUserAlreadyShownInTurn(t.messages, orphaned.content)) return t;
      const insertionIndex = trailingAssistantScaffoldStart(t.messages);
      const messages = t.messages.slice();
      messages.splice(insertionIndex, 0, buildDequeuedUserMessage(threadId, orphaned));
      return { ...t, messages };
    }),
  );
}

function appendFallbackResultText(
  get: Get,
  set: Set,
  threadId: string,
  resultStatus: ThreadStatus,
  data: any,
): void {
  const resultText = resultStatus === 'completed' ? resultTextToAssistantMessage(data) : null;
  if (!resultText || !isHydrated(get(), threadId)) return;
  let appendedResultMessage = false;
  set((s) =>
    mutations.applyThreadDataPatch(s, threadId, (t) => {
      // A window that ends before the newest messages says nothing about the
      // turn's last reply, and an append there would sit past an unloaded gap.
      if (t.hasMoreAfter || hasAssistantContentAfterLastUser(t.messages)) return t;
      appendedResultMessage = true;
      const role: MessageRole = 'assistant';
      const message = {
        id: crypto.randomUUID(),
        threadId,
        role,
        content: resultText,
        timestamp: new Date().toISOString(),
      };
      return { ...t, ...appendLiveMessages(t, [message]) };
    }),
  );
  if (appendedResultMessage) {
    patchSidebarLastAssistant(threadId, resultText);
  }
}

function refreshProjectAfterResult(
  get: Get,
  threadId: string,
  foundInSidebar: boolean,
  loadThreadsForProject: (projectId: string) => Promise<void>,
): void {
  const payloadEntry = get().threadDataById[threadId];
  const projectIdForRefresh =
    payloadEntry && !isScratch(payloadEntry)
      ? payloadEntry.projectId
      : getProjectIdForThread(threadId);
  if (projectIdForRefresh) {
    setTimeout(() => loadThreadsForProject(projectIdForRefresh), 500);
  } else if (!foundInSidebar) {
    scheduleProjectRefresh(get);
  }
}

/**
 * The end of a turn whose thread a command still holds (openspec
 * `thread-running-while-command-holds`): the turn is over, the run is not. The
 * status stays `running`; only the turn's cost and a message dequeued for it
 * are applied. No refresh, no read mark and no toast: nothing finished.
 */
function applyHeldTurnEnd(get: Get, set: Set, threadId: string, data: any): void {
  wsLog.info('result of a held turn', { threadId, cost: String(data.cost ?? '') });
  const withCost = <T extends Thread>(t: T): T =>
    data.cost === undefined || data.cost === t.cost ? t : { ...t, cost: data.cost };
  patchSidebarThread(threadId, withCost);
  set(mutations.applyThreadDataPatch(get(), threadId, withCost));
  flushOrphanedDequeuedMessage(get, set, threadId);
}

export function handleWSResult(get: Get, set: Set, threadId: string, data: any): void {
  // The server has spoken about this thread's status: an optimistic
  // `running` from a send is no longer something to undo.
  settlePreSendState(threadId);
  // Invalidate the cached snapshot unconditionally so the next selectThread()
  // refetches the final messages/tool calls/resultInfo from the server.
  invalidateThreadData(threadId);

  const state = get();
  const loadThreadsForProject = state.loadThreadsForProject;
  if (!isHydrated(state, threadId)) {
    maybeBuffer(state, threadId, 'result', data);
  }

  if (data.held) {
    applyHeldTurnEnd(get, set, threadId, data);
    return;
  }

  const machineEvent = wsEventToMachineEvent('agent:result', data);
  if (!machineEvent) {
    wsLog.warn('Invalid result event', {
      threadId,
      data: JSON.stringify(data).slice(0, 200),
    });
    return;
  }

  const serverStatus: ThreadStatus = data.status ?? 'completed';
  let resultStatus: ThreadStatus = serverStatus;
  wsLog.info('result processing', {
    threadId,
    serverStatus,
    cost: String(data.cost ?? ''),
    errorReason: data.errorReason ?? '',
    hydrated: String(isHydrated(state, threadId)),
  });

  const foundInSidebar = patchSidebarThread(threadId, (t) => {
    const newStatus = transitionThreadStatus(threadId, machineEvent, t.status, data.cost ?? t.cost);
    const nextStatus = newStatus !== t.status ? newStatus : serverStatus;
    resultStatus = nextStatus;
    return applyResultToRow(t, nextStatus, data);
  });
  const sidebarHitScratch = readThreadIndex().scratchThreadIds.includes(threadId);

  set(
    mutations.applyThreadDataPatch(state, threadId, (t) =>
      applyThreadPayloadResult(t, machineEvent, serverStatus, data, threadId),
    ),
  );

  flushOrphanedDequeuedMessage(get, set, threadId);
  appendFallbackResultText(get, set, threadId, resultStatus, data);

  // The user is looking at it: it is read at once, so it shows no unread dot.
  if (isThreadFocused(threadId) && TERMINAL_READ_STATUSES.has(resultStatus)) {
    useThreadReadStore.getState().markRead(threadId);
  }

  if (resultStatus === 'waiting') return;

  if (!sidebarHitScratch) {
    refreshProjectAfterResult(get, threadId, foundInSidebar, loadThreadsForProject);
  }

  if (!data.continuesAutomatically) {
    notifyThreadResult(threadId, resultStatus, get, data.errorReason);
  }
}

// ── Toast helper ────────────────────────────────────────────────

/** Toast messages, keyed by the agent's error reason. */
const ERROR_REASON_MESSAGES = new Map<string, string>(
  Object.entries({
    error_max_turns: 'Max turns reached — send a follow-up to continue',
    error_max_budget_usd: 'Budget limit exceeded',
    error_during_execution: 'Error during execution',
    provider_error: 'Provider error (rate limit or API error)',
  } satisfies Record<string, string>),
);

/**
 * Factory threads are not in the sidebar (they live in the factory queue), so
 * the completion of each step is not toasted either. Failures still show.
 */
function isQuietFactoryCompletion(
  resultStatus: ThreadStatus,
  row: Thread | undefined,
  loaded: Thread | undefined,
): boolean {
  return resultStatus === 'completed' && isFactoryThread(row ?? loaded);
}

/** The title and project a result toast names and links to. */
function resultToastTarget(row: Thread | undefined, payload: Thread | undefined) {
  let threadTitle = 'Thread';
  let projectId: string | null = null;
  if (row) {
    threadTitle = row.title ?? threadTitle;
    // Scratch threads keep projectId = null, so downstream notification
    // routing falls through to a no-op rather than guessing.
    if (!isScratch(row)) projectId = row.projectId;
  }
  // Fallback: use the loaded payload if the thread wasn't found in sidebar data.
  if (threadTitle === 'Thread' && payload) {
    threadTitle = payload.title ?? threadTitle;
    projectId = projectId ?? payload.projectId;
  }
  return { threadTitle, projectId };
}

/** A message's start as one line of plain text, without its Markdown marks. */
function plainSnippet(markdown: string | undefined): string {
  return (markdown ?? '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)?/g, '$1')
    .replace(/^\s*#+\s+/gm, '')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Under the title: how the run ended and its project, then the agent's last words. */
function resultToastDescription(
  outcome: string,
  projectId: string | null,
  lastMessage: string | undefined,
): string {
  const facts = [outcome, readProject(projectId)?.name].filter(Boolean).join(' · ');
  return [facts, plainSnippet(lastMessage)].filter(Boolean).join('\n');
}

function notifyThreadResult(
  threadId: string,
  resultStatus: ThreadStatus,
  get: Get,
  errorReason?: string,
): void {
  // Look up the thread from the unified index. Project / scratch / unknown
  // all resolve uniformly. Falls back to the loaded payload for cases where
  // the thread was never loaded into the sidebar.
  const state = get();
  const row = readThreadRow(threadId);
  const payload = state.threadDataById[threadId];
  if (isQuietFactoryCompletion(resultStatus, row, payload)) return;
  const { threadTitle, projectId } = resultToastTarget(row, payload);

  const title = createElement(ThreadTitle, {
    thread: { title: threadTitle },
    variant: 'toast',
    fallback: 'Thread',
  });

  const navigate = getNavigate();
  // "View" shows the thread in the grid at its last message: its column flashes
  // if it is already there, otherwise the grid opens with the thread in it.
  const navigateToThread = () => {
    if (projectId && navigate) {
      showLatestInGrid(threadId, navigate);
      toast.dismiss(`result-${threadId}`);
    }
  };

  const toastOpts: Parameters<typeof toast.success>[1] = {
    id: `result-${threadId}`,
    action: { label: i18n.t('toast.viewThread'), onClick: navigateToThread },
    duration: 6000,
  };
  const lastMessage = (row ?? payload)?.lastAssistantMessage;
  if (resultStatus === 'completed') {
    toast.success(title, {
      ...toastOpts,
      description: resultToastDescription(
        i18n.t('thread.status.completed'),
        projectId,
        lastMessage,
      ),
    });
  } else if (resultStatus === 'failed') {
    const reason = errorReason
      ? (ERROR_REASON_MESSAGES.get(errorReason) ?? errorReason)
      : 'Unknown error';
    toast.error(title, {
      ...toastOpts,
      description: resultToastDescription(
        `${i18n.t('thread.status.failed')}: ${reason}`,
        projectId,
        undefined,
      ),
      duration: 8000,
    });
  }
}
