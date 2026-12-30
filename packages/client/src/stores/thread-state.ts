/**
 * `ThreadState` — the Zustand store's full state + action surface.
 *
 * Lives in its own file (separate from `thread-store.ts`) so peer modules
 * — `thread-mutations`, `thread-select-helpers`, `thread-ws-handlers`,
 * `thread-types` — can reference the shape without importing `thread-store`,
 * which would close a cycle (those modules are imported by `thread-store`).
 */

import type { Thread, AgentModel, EffortLevel, PermissionMode, ThreadStage } from '@funny/shared';

import type { OptimisticThreadSeed } from './optimistic-thread';
import type { AgentInitInfo, ThreadWithMessages } from './thread-types';

export interface ThreadState {
  // Thread rows and list order live in the data layer's threads collection
  // (`src/data/threads`). Read them with the hooks in `data/threads/hooks.ts`
  // (React) or `data/threads/read.ts` (imperative).

  selectedThreadId: string | null;
  /**
   * The "thread gordo" map — payload (messages, toolCalls, threadEvents,
   * initInfo, …) for every thread that's currently visible
   * either in the right pane (anchored by `selectedThreadId`) or in a
   * live column (anchored by `registerLiveThread` refcount). Both surfaces
   * read and write through this single map; WS handlers patch it via
   * `mutations.applyThreadDataPatch`, which also mirrors the entry onto
   * `activeThread` when it matches `selectedThreadId`.
   */
  threadDataById: Record<string, ThreadWithMessages>;
  /**
   * Derived mirror of `threadDataById[selectedThreadId]`. Kept in sync by
   * the mutation helpers in `thread-mutations.ts` so legacy consumers that
   * read `s.activeThread` keep working. It is the
   * last thread opened, maybe no longer on screen.
   * @deprecated ask `lib/thread-focus.ts` for the thread the user has open.
   */
  activeThread: ThreadWithMessages | null;
  /**
   * The thread whose last `selectThread` load failed (deleted, no access, or
   * the request timed out). The view shows a static "could not load" state
   * for it instead of a spinner. Cleared by the next selection.
   */
  threadLoadFailedId: string | null;
  /** Setup progress keyed by threadId — survives thread switches */
  setupProgressByThread: Record<string, import('@/components/GitProgressModal').GitProgressStep[]>;

  loadThreadsForProject: (projectId: string, includeArchived?: boolean) => Promise<void>;
  /** Several projects' lists with one request (`loadProjectsThreads`). */
  loadThreadsForProjects: (
    projectIds: readonly string[],
    includeArchived?: boolean,
  ) => Promise<void>;
  /** Load the current user's scratch threads. */
  loadScratchThreads: () => Promise<void>;
  /** Load the threads other users have shared with the current user. */
  loadSharedThreads: () => Promise<void>;
  /** Add a freshly created scratch thread to the local cache. */
  addScratchThread: (thread: Thread) => void;
  /**
   * Hold the row of a thread the user just created, before its project's list
   * refresh lands, so whatever follows the selection (the review pane) sees its
   * project at once instead of a thread with none.
   */
  adoptCreatedThread: (thread: Thread) => void;
  /** Load the next page of threads for a project (appends to existing list) */
  loadMoreThreads: (projectId: string, includeArchived?: boolean) => Promise<void>;
  selectThread: (threadId: string | null) => Promise<void>;
  /**
   * Warm the prefetch cache for a thread (e.g. on hover) so the subsequent
   * selectThread call can resolve from cache instead of awaiting the network.
   * No-op if already cached or if the thread is currently active.
   */
  prefetchThread: (threadId: string) => void;
  archiveThread: (threadId: string, projectId: string) => Promise<void>;
  unarchiveThread: (threadId: string, projectId: string, stage: ThreadStage) => Promise<void>;
  renameThread: (threadId: string, projectId: string, title: string) => Promise<void>;
  pinThread: (threadId: string, projectId: string, pinned: boolean) => Promise<void>;
  updateThreadStage: (threadId: string, projectId: string, stage: ThreadStage) => Promise<void>;
  /** Persist the mode to use for this thread's next agent execution. */
  updateThreadPermissionMode: (
    threadId: string,
    permissionMode: PermissionMode,
  ) => Promise<boolean>;
  /**
   * Delete a thread. Resolves `true` once the server deleted it; on `false`
   * the row is back in its lists and an error toast was shown.
   * `deleteBranch`: the worktree thread's branch goes with its worktree.
   */
  deleteThread: (
    threadId: string,
    projectId: string,
    options?: { deleteBranch?: boolean },
  ) => Promise<boolean>;
  /** Delete a scratch thread (no project / no worktree). Same result as `deleteThread`. */
  deleteScratchThread: (threadId: string) => Promise<boolean>;
  /**
   * A thread shared with the current user was revoked by its owner. Drop it
   * locally (sidebar + active view) WITHOUT calling the delete API — the user
   * never owned it. Fired by the `thread:share-revoked` WS event.
   */
  handleShareRevoked: (threadId: string) => void;
  /**
   * The thread was deleted (here, in another tab, or by another client) —
   * the `thread:deleted` WS event. Drop it from every list and, if it is
   * open, clear the selection so the detail view leaves it.
   */
  handleThreadDeleted: (threadId: string) => void;
  appendOptimisticMessage: (
    threadId: string,
    content: string,
    images?: any[],
    model?: AgentModel,
    permissionMode?: PermissionMode,
    fileReferences?: { path: string; type?: 'file' | 'folder' }[],
    effort?: EffortLevel,
  ) => void;
  rollbackOptimisticMessage: (threadId: string) => void;
  /**
   * Undo the `running` an optimistic send put on a thread, when that send did
   * not start anything. A no-op once the server has reported the thread's
   * status since the send.
   */
  revertOptimisticRun: (threadId: string) => void;
  /**
   * Load the page before / after the loaded window of a thread: `threadId`
   * when given (a grid column paginates its own thread), the active one
   * otherwise.
   */
  loadOlderMessages: (threadId?: string) => Promise<void>;
  loadNewerMessages: (threadId?: string) => Promise<void>;
  jumpToLatestMessages: (threadId?: string) => Promise<void>;
  /**
   * Load older message pages for a thread until the given message id is
   * present in the loaded window (or there is nothing left to load).
   * Returns true when the message ended up loaded. Used by in-thread search
   * to navigate to matches that live in not-yet-paginated history.
   */
  loadMessagesUntil: (threadId: string, messageId: string) => Promise<boolean>;
  /** Refetch a loaded thread and merge what it missed. */
  refreshThread: (threadId: string, options?: { reuseSnapshot?: boolean }) => Promise<void>;
  /** Refetch a loaded thread that missed events while it was off screen. */
  refreshIfStale: (threadId: string) => Promise<void>;
  /** A loaded thread may have missed events: refetch it when visible, else when it reappears. */
  resyncThread: (threadId: string) => Promise<void>;
  /** `resyncThread` for every loaded thread, the focused one first (a reconnect). */
  resyncLoadedThreads: () => Promise<void>;
  /** Refetch every loaded thread list (rows only, no messages). */
  refreshLoadedThreadLists: () => Promise<void>;
  /** One read of the last changed threads of every project. */
  refreshRecentThreads: () => Promise<void>;
  clearProjectThreads: (projectId: string) => void;

  // Agent lifecycle actions — centralize API calls that components previously made directly
  sendMessage: (
    threadId: string,
    content: string,
    options?: {
      model?: AgentModel;
      permissionMode?: PermissionMode;
      images?: any[];
    },
  ) => Promise<boolean>;
  stopThread: (threadId: string) => Promise<void>;
  approveTool: (
    threadId: string,
    toolName: string,
    approved: boolean,
    options?: { scope?: 'once' | 'always'; pattern?: string; toolInput?: string },
  ) => Promise<boolean>;
  searchThreadContent: (query: string, projectId?: string) => Promise<any>;

  // Thread data registration (for LiveColumnsView and any future surface
  // that needs to keep a thread hydrated outside the right pane).
  registerLiveThread: (threadId: string) => Promise<void>;
  /**
   * Show a thread being created under its client-chosen id at once: its row
   * and an unconfirmed payload holding the user's message, anchored until the
   * create settles (openspec `optimistic-thread-create`).
   */
  seedCreatedThread: (seed: OptimisticThreadSeed) => void;
  /** The server created it: adopt its row, load its payload, release the anchor. */
  confirmCreatedThread: (thread: Thread) => Promise<void>;
  /** The create failed: remove the thread from every list and store. */
  discardCreatedThread: (threadId: string) => void;
  unregisterLiveThread: (threadId: string) => void;

  // WebSocket event handlers
  handleWSInit: (threadId: string, data: AgentInitInfo) => void;
  handleWSMessage: (
    threadId: string,
    data: { messageId?: string; role: string; content: string },
  ) => void;
  handleWSToolCall: (
    threadId: string,
    data: { toolCallId?: string; messageId?: string; name: string; input: unknown },
  ) => void;
  handleWSToolOutput: (threadId: string, data: { toolCallId: string; output: string }) => void;
  handleWSStatus: (threadId: string, data: { status: string }) => void;
  handleWSStageChanged: (
    threadId: string,
    data: { fromStage: ThreadStage | null; toStage: ThreadStage; projectId: string },
  ) => void;
  handleWSError: (threadId: string, data: { error?: string }) => void;
  handleWSResult: (threadId: string, data: any) => void;
  handleWSQueueUpdate: (
    threadId: string,
    data: {
      threadId: string;
      queuedCount: number;
      nextMessage?: string;
      paused?: boolean;
      reordered?: boolean;
    },
  ) => void;
  handleWSCompactBoundary: (
    threadId: string,
    data: { trigger: 'manual' | 'auto'; preTokens: number; postTokens?: number; timestamp: string },
  ) => void;
  handleWSContextUsage: (
    threadId: string,
    data: import('@funny/shared').WSContextUsageData,
  ) => void;

  // Worktree setup progress handlers
  handleWSWorktreeSetup: (
    threadId: string,
    data: {
      step: string;
      label: string;
      status: 'running' | 'completed' | 'failed';
      error?: string;
    },
  ) => void;
  handleWSWorktreeSetupComplete: (
    threadId: string,
    data: { branch: string; worktreePath?: string },
  ) => void;
}
