import type { AgentModel, Thread, ThreadEvent, WSThreadDeletedData } from '@funny/shared';
import { AUTO_MODEL } from '@funny/shared/models';
import { startTransition } from 'react';

import { applyJobEvent, applyWatcherEvent } from '@/data/background/loaders';
import { applyCommentAdded, applyCommentDeleted } from '@/data/comments/store';
import { fetchProjectBranches } from '@/data/projects/branches';
import { EVERY_GIT_HISTORY, notifyGitHistoryChanged } from '@/lib/git-history-invalidation';
import { turnOutcomesFromEvents } from '@/lib/turn-outcomes-from-events';
import { buildPath } from '@/lib/url';
import { clientComposition } from '@/platform/client-composition';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';
import { useDeviceUsageStore } from '@/stores/device-usage-store';
import { findThreadById } from '@/stores/store-bridge';
import * as threadMutations from '@/stores/thread-mutations';
import { patchThreadRow } from '@/stores/thread-row-writes';
import { useThreadStore } from '@/stores/thread-store';
import { getNavigate } from '@/stores/thread-store-internals';
import { adoptStoredPromptId } from '@/stores/thread-store-messages';
import type { ThreadWithMessages } from '@/stores/thread-types';

// Thread, presence, pipeline and background-entity realtime handlers.

/** Bump a thread's comment-count badge live (floored at 0). */
function adjustCommentCount(threadId: string, delta: number): void {
  patchThreadRow(threadId, (t) => ({
    ...t,
    commentCount: Math.max(0, (t.commentCount ?? 0) + delta),
  }));
}

export function upsertWatcher(_threadId: string, data: any): void {
  if (data?.watcher) applyWatcherEvent(data.watcher);
}

export function upsertJob(_threadId: string, data: any): void {
  if (data?.job) applyJobEvent(data.job);
}

type PipelineStoreState = ReturnType<
  (typeof import('@/stores/pipeline-store'))['usePipelineStore']['getState']
>;
export function withPipelineStore(apply: (store: PipelineStoreState) => void): void {
  import('@/stores/pipeline-store').then(({ usePipelineStore }) => {
    apply(usePipelineStore.getState());
  });
}

type PresenceStoreState = ReturnType<
  (typeof import('@/stores/presence-store'))['usePresenceStore']['getState']
>;
export function withPresenceStore(apply: (store: PresenceStoreState) => void): void {
  import('@/stores/presence-store').then(({ usePresenceStore }) => {
    apply(usePresenceStore.getState());
  });
}

export function handleThreadCreated(_threadId: string, data: any): void {
  // Scratch threads have no project (projectId is '' / null). Calling
  // loadThreadsForProject('') would fall through to api.listThreads()
  // with no filter, leaking every user thread into threadsByProject['']
  // and duplicating the sidebar Activity section. Scratch threads are
  // handled separately via addScratchThread on the create path.
  if (data.projectId) {
    useThreadStore.getState().loadThreadsForProject(data.projectId);
  }
}

export function handleThreadComment(threadId: string, data: any): void {
  // A new comment was posted — append it live for every current viewer and
  // bump the header badge. See thread-sharing design D9.
  if (data.comment) {
    applyCommentAdded(data.comment);
    adjustCommentCount(threadId, +1);
  }
}

export function handleThreadCommentDeleted(threadId: string, data: any): void {
  if (data.commentId) {
    applyCommentDeleted(data.commentId);
    adjustCommentCount(threadId, -1);
    return;
  }
  // Legacy payload without an id — fall back to a refetch.
  void useThreadStore.getState().resyncThread(threadId);
}

export function handleThreadStageChanged(threadId: string, data: any): void {
  useThreadStore.getState().handleWSStageChanged(threadId, {
    fromStage: data.fromStage ?? null,
    toStage: data.toStage,
    projectId: data.projectId,
  });
}

/** A field that moves the thread; `null` counts (a removed worktree clears its path and branch). */
const LOCATION_FIELDS = [
  'branch',
  'baseBranch',
  'worktreePath',
  'containerUrl',
  'mergedAt',
  'mode',
];

function hasLocationChange(data: any): boolean {
  return LOCATION_FIELDS.some((field) => data[field] !== undefined);
}

function patchPermissionMode(threadId: string, permissionMode: any): void {
  patchThreadRow(threadId, (thread) => ({ ...thread, permissionMode }));
  // Payloads opened before their row exists (a very early event) keep their own copy.
  useThreadStore.setState((state) =>
    threadMutations.applyThreadDataPatch(state, threadId, (thread) => ({
      ...thread,
      permissionMode,
    })),
  );
}

export function handleThreadUpdated(threadId: string, data: any): void {
  const store = useThreadStore.getState();
  const moved = hasLocationChange(data);
  if (data.resync || data.archived || moved) {
    void store.resyncThread(threadId);
  }
  if (data.status) {
    store.handleWSStatus(threadId, { status: data.status });
  }
  if (data.archived || moved) {
    void store.refreshLoadedThreadLists();
  }
  if (moved) {
    refetchProjectBranchesOnCheckout(threadId, data);
  }
  if (data.permissionMode) {
    patchPermissionMode(threadId, data.permissionMode);
  }
  if (data.provider || data.model) {
    patchAgentSelection(threadId, data);
  }
  if (data.routedModel) {
    patchRoutedModel(threadId, data.routedModel);
  }
  if (data.title) {
    patchTitle(threadId, data.title);
  }
}

/** The server chose the model of the newest message: it shows that one instead of `auto`. */
function patchRoutedModel(threadId: string, routedModel: string): void {
  // SAFETY: the server only sends models of its registry.
  const model = routedModel as AgentModel;
  useThreadStore.setState((state) =>
    threadMutations.applyThreadDataPatch(state, threadId, (thread) => {
      const index = thread.messages.findLastIndex((message) => message.role === 'user');
      const listed = thread.messages[index];
      // Older pages can push the newest message out of the list, but not out of this copy.
      const last = thread.lastUserMessage;
      const isNewest = !thread.hasMoreAfter || listed?.id === last?.id;
      const isListed = isNewest && listed?.model === AUTO_MODEL;
      const isLast = last?.model === AUTO_MODEL;
      if (!isListed && !isLast) return null;
      return {
        ...thread,
        messages: isListed ? thread.messages.with(index, { ...listed, model }) : thread.messages,
        lastUserMessage: isLast ? { ...last, model } : last,
      };
    }),
  );
}

/** A generated title replaced the prompt's: the row and the loaded payload take it. */
function patchTitle(threadId: string, title: string): void {
  const apply = <T extends Thread>(thread: T): T => ({ ...thread, title });
  patchThreadRow(threadId, apply);
  useThreadStore.setState((state) => threadMutations.applyThreadDataPatch(state, threadId, apply));
}

/** A follow-up switched provider or model: the row and the loaded payload take it. */
function patchAgentSelection(threadId: string, data: { provider?: string; model?: string }): void {
  const apply = <T extends Thread>(thread: T): T => {
    const next = { ...thread };
    if (data.provider) next.provider = data.provider;
    if (data.model) {
      // SAFETY: the runner persisted this model after the send route validated it.
      next.model = data.model as AgentModel;
    }
    return next;
  };
  patchThreadRow(threadId, apply);
  useThreadStore.setState((state) => threadMutations.applyThreadDataPatch(state, threadId, apply));
}

/**
 * A branch change of a thread changes its project's branch listing: a local
 * thread's agent checked a branch out in the project's own directory (the
 * runner's branch-drift check sends it), or a merge removed a worktree. The
 * review pane of a local thread shows the project's current branch from that
 * listing, which otherwise stays on the old branch until its next refetch.
 */
function refetchProjectBranchesOnCheckout(threadId: string, data: any): void {
  if (data.branch === undefined) return;
  const projectId = findThreadById(threadId)?.projectId;
  if (projectId) void fetchProjectBranches(projectId, { force: true });
}

export function handlePresenceJoin(threadId: string, data: any): void {
  if (data.viewer) {
    withPresenceStore((store) => store.upsertViewer(threadId, data.viewer));
  }
}

export function handleShareRevoked(threadId: string): void {
  // The owner revoked our access — drop the thread + its presence.
  withPresenceStore((store) => store.clearThread(threadId));
  useThreadStore.getState().handleShareRevoked(threadId);
}

export function handleThreadDeleted(
  threadId: string,
  data: Partial<WSThreadDeletedData> | undefined,
): void {
  // Deleted here, in another tab, or by another client (spec: thread deleted
  // elsewhere): drop it from every list and leave its detail view if open.
  const wasOpen = clientComposition.platform.navigation.current().pathname.includes(threadId);
  withPresenceStore((store) => store.clearThread(threadId));
  useDesktopPanelStore.getState().clearThread(threadId);
  useDeviceUsageStore.getState().clearThread(threadId);
  useThreadStore.getState().handleThreadDeleted(threadId);
  if (!wasOpen) return;
  const navigate = getNavigate();
  const projectId = data?.projectId;
  navigate?.(buildPath(projectId ? `/projects/${projectId}` : '/'));
}

function outcomeKey(event: any): string | undefined {
  if (!event) return undefined;
  const [d] = turnOutcomesFromEvents([event]).values();
  return d ? `${d.userMessageId}|${d.status}|${d.completedAt}` : undefined;
}

/**
 * The runtime broadcasts a `turn_outcome` with a fresh id, not the id the
 * server stored. A refetch that already read the stored row (e.g. on the
 * stopped status) would otherwise get the broadcast appended as a second
 * outcome, and a stop would show twice: the inline row and the stopped card.
 */
function isSameTurnOutcome(a: any, b: any): boolean {
  const key = outcomeKey(b);
  return key !== undefined && outcomeKey(a) === key;
}

/**
 * A failed or stopped turn's outcome names its prompt by the stored id, while a
 * prompt sent from this tab is still shown under a local one. Once a new run is
 * open the last prompt may be that run's, so it is left alone.
 */
function withEndedPrompt(thread: ThreadWithMessages, event: ThreadEvent): ThreadWithMessages {
  const [outcome] = turnOutcomesFromEvents([event]).values();
  if (!outcome || outcome.status === 'completed' || thread.status !== outcome.status) return thread;
  return adoptStoredPromptId(thread, outcome.userMessageId);
}

/**
 * A timeline event: added to the thread's loaded payload, whichever thread it
 * is (a grid column's thread is loaded without being the selected one).
 */
export function handleThreadEvent(threadId: string, data: any) {
  const event = data?.event;
  if (!event) return;
  startTransition(() => {
    useThreadStore.setState((state) =>
      threadMutations.applyThreadDataPatch(state, threadId, (thread) => {
        const existing = thread.threadEvents ?? [];
        if (event.id && existing.some((e: any) => e.id === event.id)) return null;
        if (existing.some((e: any) => isSameTurnOutcome(e, event))) return null;
        return { ...withEndedPrompt(thread, event), threadEvents: [...existing, event] };
      }),
    );
  });
}

export function handleRunnerStatus(data: any) {
  const status = data?.status;
  if (status !== 'online' && status !== 'offline') return;
  import('@/stores/runner-status-store').then(({ useRunnerStatusStore }) => {
    const wasOffline = useRunnerStatusStore.getState().status === 'offline';
    useRunnerStatusStore.getState().setStatus(status);
    // A restarted runner follows a repository again only once its graph is read.
    if (wasOffline && status === 'online') notifyGitHistoryChanged(EVERY_GIT_HISTORY);
  });
}
