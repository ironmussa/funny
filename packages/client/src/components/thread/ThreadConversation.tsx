import { DEFAULT_FOLLOW_UP_MODE } from '@funny/shared/models';
import { useReducedMotion } from 'motion/react';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';

import { PromptInput } from '@/components/PromptInput';
import { RenderProfiler } from '@/components/RenderProfiler';
import { useRunningThreadJobs } from '@/components/thread/CommandWaiting';
import { HeldThreadMessages } from '@/components/thread/HeldThreadMessages';
import { EMPTY_MESSAGES } from '@/components/thread/MemoizedMessageList.constants';
import { MessageStream, type MessageStreamHandle } from '@/components/thread/MessageStream';
import { MissingWorktreeGate } from '@/components/thread/MissingWorktreeNotice';
import { useThreadCheckpoints } from '@/components/thread/use-thread-checkpoints';
import { useThreadHandlers } from '@/components/thread/use-thread-handlers';
import { openTool } from '@/components/workbench/workbench-controller';
import { useEventsWithLiveWorktreeCard } from '@/components/worktree/WorktreeCreatedCard';
import { readProject } from '@/data/projects/read';
import { useQueuedCount } from '@/data/queue/hooks';
import type { PromptSelection } from '@/hooks/prompt-input-types';
import { useFollowOpenCheckout } from '@/hooks/use-follow-open-checkout';
import { useImageLightbox } from '@/hooks/use-image-lightbox';
import { useKnownMessageIds } from '@/hooks/use-known-message-ids';
import { useThreadLoadCommitTelemetry } from '@/hooks/use-thread-load-commit-telemetry';
import { useTodoSnapshotIndex } from '@/hooks/use-todo-panel';
import { sessionChangesFromEvents } from '@/lib/session-changes-from-events';
import {
  canDoGitOps,
  canForkAndRewindCode,
  canRewindCode,
  canSteerShare,
  isReadOnlyShare,
  isUnconfirmedThread,
} from '@/lib/thread-variant';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth-store';
import { useReviewPaneStore } from '@/stores/review-pane-store';
import {
  useCompactionEvents,
  useThreadCore,
  useThreadEvents,
  useThreadMessages,
} from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';

type OpenLightboxFn = (images: { src: string; alt: string }[], index: number) => void;

interface ThreadConversationProps {
  /** Shared stream handle (the host uses it for the timeline / scroll). */
  streamRef: RefObject<MessageStreamHandle | null>;
  /** Host-rendered search bar — positioning + Ctrl+F scope differ per host. */
  searchBar?: ReactNode;
  /** Shared lightbox opener. When omitted the component uses its own. */
  onOpenLightbox?: OpenLightboxFn;
  /** Notified as the top-most visible message changes (for the timeline). */
  onVisibleMessageChange?: (id: string | null) => void;
  /** Shown in the bottom dock, right above the follow-up input (the thread recap). */
  aboveInput?: ReactNode;
  className?: string;
}

/**
 * The thread conversation column — the single source of truth for rendering a
 * thread's messages, tool cards, session-changes summary, and follow-up input.
 *
 * Shared verbatim by the main thread view (`ThreadChatView`) and each grid
 * column (`ThreadColumn`) so both behave identically. Reads the thread from
 * `ThreadProvider` context, so the caller just renders it under the right
 * provider; all messaging / checkpoint handlers are ref-scoped to that thread,
 * so multiple instances (grid columns) never interfere.
 */
export function ThreadConversation({
  streamRef,
  searchBar,
  onOpenLightbox,
  onVisibleMessageChange,
  aboveInput,
  className,
}: ThreadConversationProps) {
  const { t } = useTranslation();
  const prefersReducedMotion = useReducedMotion();
  const selfUserId = useAuthStore((s) => s.user?.id ?? null);

  const activeThread = useThreadCore();
  const stableMessages = useThreadMessages();
  const storedThreadEvents = useThreadEvents();
  const stableCompactionEvents = useCompactionEvents();
  const loadOlderMessages = useThreadStore((s) => s.loadOlderMessages);
  const loadNewerMessages = useThreadStore((s) => s.loadNewerMessages);
  const jumpToLatestMessages = useThreadStore((s) => s.jumpToLatestMessages);
  const refreshAfterRevert = useReviewPaneStore((s) => s.notifyDirty);

  // A sharee (viewing a thread they don't own) is read-only UNLESS their grant
  // level is `steer` — mirrors the server's requireThreadSteer gate.
  const readOnlyShare =
    isReadOnlyShare(activeThread, selfUserId) && !canSteerShare(activeThread, selfUserId);

  const setPromptRef = useRef<((text: string) => void) | null>(null);
  const promptSelectionRef = useRef<PromptSelection | null>(null);
  const activeThreadRef = useRef(activeThread);
  useLayoutEffect(() => {
    activeThreadRef.current = activeThread;
  }, [activeThread]);
  const sendingRef = useRef(false);
  const handlerRefs = useMemo(() => ({ activeThreadRef, sendingRef, streamRef }), [streamRef]);
  const checkpointRefs = useMemo(() => ({ activeThreadRef }), []);

  const {
    sending,
    handleSend,
    handleStop,
    handlePermissionApproval,
    handlePermissionDecision,
    handleToolRespond,
  } = useThreadHandlers(handlerRefs);
  const { handleFork, handleRewind, handleForkAndRewind, forkingMessageId } =
    useThreadCheckpoints(checkpointRefs);

  // While the thread prepares its worktree, its card shows live in the
  // conversation until the runner stores it (`worktree:created`).
  const stableThreadEvents = useEventsWithLiveWorktreeCard(
    storedThreadEvents,
    activeThread?.id,
    activeThread?.status,
  );

  // Changes made to its checkout outside funny reach it while it is shown.
  useFollowOpenCheckout(activeThread);

  // How long a fetched thread took to commit here after it landed in the store.
  useThreadLoadCommitTelemetry(activeThread?.id, stableMessages);

  // Track which message/tool-call IDs existed when the thread was loaded.
  const knownIds = useKnownMessageIds(activeThread?.id, stableMessages);

  const snapshotMap = useTodoSnapshotIndex();

  const internalLightbox = useImageLightbox();
  const openLightbox = onOpenLightbox ?? internalLightbox.openLightbox;

  // Per-session changed-files summaries: replayed verbatim from the frozen
  // `changed_files_summary` thread event at the end of each session. Git-capable,
  // non-external threads only; a running session has no event yet → no card.
  const isExternal = activeThread?.provider === 'external';
  const gitCapable = !!activeThread && canDoGitOps(activeThread) && !isExternal;
  const sessionChanges = useMemo(
    () => (gitCapable ? sessionChangesFromEvents(stableThreadEvents) : undefined),
    [gitCapable, stableThreadEvents],
  );
  const uiQueuedCount = useQueuedCount(activeThread?.id);
  const runningJobs = useRunningThreadJobs(activeThread?.id);
  // Every message row takes this as a prop: a new function per render would
  // re-render them all on each streamed event.
  const activeThreadId = activeThread?.id;
  const handleSessionReverted = useCallback(() => {
    if (activeThreadId) refreshAfterRevert(activeThreadId);
  }, [activeThreadId, refreshAfterRevert]);
  // Paging names this conversation's thread: a grid column's thread is not the
  // active one, and paging the active one left the column stuck on its last page.
  const loadOlder = useCallback(() => {
    if (activeThreadId) void loadOlderMessages(activeThreadId);
  }, [activeThreadId, loadOlderMessages]);
  const loadNewer = useCallback(() => {
    if (activeThreadId) void loadNewerMessages(activeThreadId);
  }, [activeThreadId, loadNewerMessages]);
  const jumpToLatest = useCallback(() => {
    if (activeThreadId) void jumpToLatestMessages(activeThreadId);
  }, [activeThreadId, jumpToLatestMessages]);

  if (!activeThread) return null;

  const pagination = {
    hasMore: activeThread.hasMore ?? false,
    hasMoreAfter: activeThread.hasMoreAfter ?? false,
    loadingMore: activeThread.loadingMore ?? false,
    load: loadOlder,
    loadAfter: loadNewer,
    jumpToLatest,
    total: activeThread.totalMessages ?? 0,
    windowStart: activeThread.windowStart ?? 0,
  };

  // While one of its background commands runs the thread is still working: the
  // runtime queues a follow-up until the command ends and the agent has read its
  // result, and Stop ends the command too. An answer to a question the agent is
  // waiting on is still delivered (openspec `job-check-ins`).
  // The runner stores a thread held by a command as `running`.
  const holdsForJob = activeThread.status === 'running' && runningJobs.length > 0;
  const isRunning = activeThread.status === 'running' || uiQueuedCount > 0 || holdsForJob;
  // Until the server confirms a thread being created, the prompt stays in place but inert.
  const unconfirmed = isUnconfirmedThread(activeThread);
  const currentProject = readProject(activeThread.projectId);
  const followUpMode = currentProject?.followUpMode || DEFAULT_FOLLOW_UP_MODE;
  const isQueueMode = followUpMode === 'queue' || holdsForJob;
  const gitOps = canDoGitOps(activeThread);

  return (
    <div className={cn('relative flex min-h-0 min-w-0 flex-1 flex-col', className)}>
      {searchBar}
      <RenderProfiler surface="conversation">
        <MessageStream
          ref={streamRef}
          threadId={activeThread.id}
          status={activeThread.status}
          messages={stableMessages ?? EMPTY_MESSAGES}
          lastUserMessage={activeThread.lastUserMessage}
          leadingUserMessage={activeThread.leadingUserMessage}
          threadEvents={stableThreadEvents}
          compactionEvents={stableCompactionEvents}
          initInfo={activeThread.initInfo}
          resultInfo={activeThread.resultInfo}
          completedAt={activeThread.completedAt}
          waitingReason={activeThread.waitingReason}
          pendingPermission={activeThread.pendingPermission}
          pendingPermissionRequest={activeThread.pendingPermissionRequest}
          permissionApprovalCapability={activeThread.permissionApprovalCapability}
          permissionRecoveryReason={
            activeThread.permissionRecoveryReason ??
            (activeThread.contextRecoveryReason === 'permission-request-expired'
              ? 'runner_lost'
              : undefined)
          }
          isExternal={isExternal}
          model={activeThread.model}
          permissionMode={activeThread.permissionMode}
          promptSelectionRef={promptSelectionRef}
          sessionChanges={sessionChanges}
          onSessionReverted={handleSessionReverted}
          onSend={handleSend}
          onPermissionApproval={handlePermissionApproval}
          onPermissionDecision={handlePermissionDecision}
          onToolRespond={handleToolRespond}
          onFork={gitOps ? handleFork : undefined}
          onRewind={gitOps ? handleRewind : undefined}
          onForkAndRewind={
            gitOps && canForkAndRewindCode(activeThread) ? handleForkAndRewind : undefined
          }
          forkingMessageId={forkingMessageId}
          rewindDisabled={!canRewindCode(activeThread)}
          rewindDisabledReason={t(
            'thread.rewindNoCheckpoints',
            'No file checkpoint has been captured for this thread yet',
          )}
          pagination={pagination}
          snapshotMap={snapshotMap}
          knownIds={knownIds}
          onOpenLightbox={openLightbox}
          onVisibleMessageChange={onVisibleMessageChange}
          prefersReducedMotion={prefersReducedMotion}
          className="min-h-0 flex-1"
          footer={
            <>
              {aboveInput}
              {/* Messages from the owner's other threads: the owner alone decides them. */}
              {activeThread.userId === selfUserId && (
                <HeldThreadMessages threadId={activeThread.id} />
              )}
              {readOnlyShare ? (
                <div
                  className="text-muted-foreground border-border border-t px-4 py-3 text-center text-xs"
                  data-testid="thread-readonly-share-notice"
                >
                  {t(
                    'thread.readOnlyShare',
                    "You're viewing a shared thread — read-only. Only the owner can send messages.",
                  )}{' '}
                  <button
                    type="button"
                    className="text-status-info hover:underline"
                    onClick={() => openTool('comments')}
                    data-testid="thread-readonly-open-comments"
                  >
                    {t('thread.readOnlyShareComment', 'Open Comments to leave a note.')}
                  </button>
                </div>
              ) : activeThread.waitingReason === 'plan' ? null : (
                // A worktree whose checkout is gone gets a notice with its
                // actions instead of the composer (missing-worktree-state).
                <MissingWorktreeGate
                  threadId={activeThread.id}
                  ownerId={activeThread.userId}
                  selfUserId={selfUserId}
                >
                  <RenderProfiler surface="prompt">
                    <PromptInput
                      onSubmit={handleSend}
                      onStop={unconfirmed ? undefined : handleStop}
                      loading={sending || unconfirmed}
                      running={isRunning && !isExternal}
                      isQueueMode={isQueueMode}
                      setPromptRef={setPromptRef}
                      selectionRef={promptSelectionRef}
                      placeholder={t('thread.nextPrompt')}
                    />
                  </RenderProfiler>
                </MissingWorktreeGate>
              )}
            </>
          }
        />
      </RenderProfiler>
      {!onOpenLightbox && internalLightbox.lightbox}
    </div>
  );
}
