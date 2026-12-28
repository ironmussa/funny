import { ArrowLeft } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { PromptInput } from '@/components/PromptInput';
import { EMPTY_MESSAGES } from '@/components/thread/message-list-constants';
import { MessageStream, type MessageStreamHandle } from '@/components/thread/MessageStream';
import { ReadOnlyThreadNotice } from '@/components/thread/ReadOnlyThreadNotice';
import { ThreadTitle } from '@/components/thread/ThreadAttachmentsBadge';
import { useFollowUpMode } from '@/components/thread/use-follow-up-mode';
import { useThreadHandlers } from '@/components/thread/use-thread-handlers';
import { LoadingState } from '@/components/ui/loading-state';
import { fetchForThread } from '@/data/git/actions';
import { useQueuedCount } from '@/data/queue/hooks';
import type { PromptSelection } from '@/hooks/prompt-input-types';
import { useBackClosesLayer } from '@/hooks/use-back-closes-layer';
import { useImageLightbox } from '@/hooks/use-image-lightbox';
import { useKnownMessageIds } from '@/hooks/use-known-message-ids';
import { useTodoSnapshotIndex } from '@/hooks/use-todo-panel';
import { isUnconfirmedThread } from '@/lib/thread-variant';
import {
  useCompactionEvents,
  useThreadEvents,
  useThreadMessages,
  useThreadSelector,
  type ThreadCore,
} from '@/stores/thread-context';
import { useThreadStore } from '@/stores/thread-store';
import { selectRightPaneOpen, useUIStore } from '@/stores/ui-store';

// Reuse the desktop review pane; lazy-loaded so it stays out of the mobile
// first-paint bundle (mirrors how App.tsx lazy-loads it).
const ReviewPane = lazy(() =>
  import('@/components/ReviewPane').then((m) => ({ default: m.ReviewPane })),
);

/** The full-screen review over the chat, and the git status its way in (the changes chip) needs. */
function MobileReview({ threadId }: { threadId: string }) {
  const { t } = useTranslation();
  const reviewPaneOpen = useUIStore(selectRightPaneOpen);
  const closeRightPanel = useUIStore((s) => s.closeRightPanel);
  // Undefined until the thread is loaded, and while the server does not know it.
  const statusThreadId = useThreadSelector((th) =>
    th && !isUnconfirmedThread(th) ? th.id : undefined,
  );
  const loaded = useThreadSelector((th) => !!th);
  const open = reviewPaneOpen && loaded;

  // The review pane is an in-place overlay on mobile, driven by the shared
  // `reviewPaneOpen` flag (the prompt-footer DiffStats chip flips it on). That
  // flag is persisted, so force it closed when entering/leaving a chat — we
  // never want to land directly in the review overlay.
  useEffect(() => {
    closeRightPanel();
    return () => closeRightPanel();
  }, [threadId, closeRightPanel]);

  useBackClosesLayer('review', open, closeRightPanel);

  // Nobody else asks for the open thread's status on a phone, and without it the
  // changes chip, the way into the review, does not show. Once the thread is loaded:
  // its row says which checkout it has.
  useEffect(() => {
    if (statusThreadId) void fetchForThread(statusThreadId);
  }, [statusThreadId]);

  if (!open) return null;
  return (
    <div
      className="bg-background fixed inset-0 z-50 flex flex-col"
      data-testid="mobile-review-overlay"
    >
      <header className="border-border flex h-9 shrink-0 items-center gap-3 border-b px-4">
        <button
          type="button"
          onClick={() => closeRightPanel()}
          aria-label={t('common.back', 'Back')}
          className="hover:bg-accent -ml-1 rounded p-1"
          data-testid="mobile-review-back"
        >
          <ArrowLeft className="icon-lg" />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold">{t('review.title')}</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-hidden">
        <Suspense fallback={<LoadingState testId="mobile-review-loading" />}>
          <ReviewPane />
        </Suspense>
      </div>
    </div>
  );
}

interface Props {
  projectId: string;
  threadId: string;
  onBack: () => void;
}

export function ChatView({ projectId: _projectId, threadId, onBack }: Props) {
  const { t } = useTranslation();
  const selectThread = useThreadStore((s) => s.selectThread);
  const activeThread = useThreadSelector((th) => th);
  const followUpMode = useFollowUpMode(activeThread);
  const stableMessages = useThreadMessages();
  const promptSelectionRef = useRef<PromptSelection | null>(null);
  const stableThreadEvents = useThreadEvents();
  const stableCompactionEvents = useCompactionEvents();
  const loadOlderMessages = useThreadStore((s) => s.loadOlderMessages);
  const prefersReducedMotion = useReducedMotion();
  const { openLightbox, lightbox } = useImageLightbox();

  // Shared messaging pipeline — same hook ThreadChatView (desktop) uses, so
  // send/stop/permission/tool-respond behave identically across form factors.
  const streamRef = useRef<MessageStreamHandle>(null);
  const activeThreadRef = useRef<ThreadCore | null>(activeThread);
  useLayoutEffect(() => {
    activeThreadRef.current = activeThread;
  }, [activeThread]);
  const sendingRef = useRef(false);
  const { sending, handleSend, handleStop, handlePermissionApproval, handleToolRespond } =
    useThreadHandlers({ activeThreadRef, sendingRef, streamRef });

  useEffect(() => {
    selectThread(threadId);
    return () => {
      selectThread(null);
    };
  }, [threadId, selectThread]);

  // Track which message/tool-call IDs existed when the thread was loaded, so
  // already-present items skip the entrance animation (matches desktop).
  const knownIds = useKnownMessageIds(activeThread?.id, stableMessages);

  const snapshotMap = useTodoSnapshotIndex();

  const isExternal = activeThread?.provider === 'external';
  const queuedCount = useQueuedCount(activeThread?.id);
  const isRunning = activeThread?.status === 'running' || queuedCount > 0;
  const hasMore = activeThread?.hasMore ?? false;
  const loadingMore = activeThread?.loadingMore ?? false;
  const totalMessages = activeThread?.totalMessages ?? 0;

  return (
    <>
      {lightbox}
      <MobileReview threadId={threadId} />
      <header className="border-border flex h-9 shrink-0 items-center gap-3 border-b px-4">
        <button
          type="button"
          onClick={onBack}
          aria-label={t('common.back', 'Back')}
          className="hover:bg-accent -ml-1 rounded p-1"
        >
          <ArrowLeft className="icon-lg" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="text-base font-semibold">
            {activeThread ? (
              <ThreadTitle
                as="span"
                title={activeThread.title}
                className="text-base font-semibold"
                containerClassName="max-w-full"
              />
            ) : (
              t('thread.loading', 'Loading...')
            )}
          </h1>
        </div>
      </header>

      {!activeThread ? (
        <LoadingState testId="mobile-chat-loading" />
      ) : (
        <>
          <MessageStream
            ref={streamRef}
            threadId={activeThread.id}
            status={activeThread.status}
            messages={stableMessages ?? EMPTY_MESSAGES}
            leadingUserMessage={activeThread.leadingUserMessage}
            threadEvents={stableThreadEvents}
            compactionEvents={stableCompactionEvents}
            initInfo={activeThread.initInfo}
            resultInfo={activeThread.resultInfo}
            completedAt={activeThread.completedAt}
            waitingReason={activeThread.waitingReason}
            pendingPermission={activeThread.pendingPermission}
            isExternal={isExternal}
            model={activeThread.model}
            permissionMode={activeThread.permissionMode}
            promptSelectionRef={promptSelectionRef}
            onSend={handleSend}
            onPermissionApproval={handlePermissionApproval}
            onToolRespond={handleToolRespond}
            pagination={{ hasMore, loadingMore, load: loadOlderMessages, total: totalMessages }}
            snapshotMap={snapshotMap}
            knownIds={knownIds}
            onOpenLightbox={openLightbox}
            prefersReducedMotion={prefersReducedMotion}
          />
          <div className="bg-background shrink-0" data-testid="mobile-chat-prompt">
            <ReadOnlyThreadNotice thread={activeThread} />
            <PromptInput
              onSubmit={handleSend}
              onStop={handleStop}
              loading={sending}
              running={isRunning && !isExternal}
              followUpMode={followUpMode}
              selectionRef={promptSelectionRef}
              placeholder={t('thread.nextPrompt')}
            />
          </div>
        </>
      )}
    </>
  );
}
