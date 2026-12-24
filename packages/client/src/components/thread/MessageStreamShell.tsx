import type { TFunction } from 'i18next';
import { ArrowDown } from 'lucide-react';
import { type ReactNode, type RefObject, useRef } from 'react';

import { REVEAL_SCROLLER_ATTR } from '@/components/live-columns/use-grid-offscreen-columns';
import { LoadingMoreBar } from '@/components/LoadingMoreBar';
import { TooltipCoverScope } from '@/components/ui/tooltip-cover';
import { cn } from '@/lib/utils';

import { ThreadCommandsDock } from './CommandWaiting';
import { TrailingFactoryCards } from './FactoryTimelineCards';
import type { MessageStreamProps } from './message-stream-types';
import { MessageStreamStatusTail } from './MessageStreamStatusTail';
import { ProviderAuthRecovery } from './ProviderAuthRecovery';
import { useReportOpenFit } from './use-report-open-fit';
import { useTurnEndHover } from './use-turn-end-hover';

interface MessageStreamShellProps {
  t: TFunction;
  scrollViewportRef: RefObject<HTMLDivElement | null>;
  contentStackRef: RefObject<HTMLDivElement | null>;
  scrollDownRef: RefObject<HTMLDivElement | null>;
  scrollToBottom: () => void;
  promptPinSpacerHeight: number;
  /** `none` for the virtual list (manual anchoring), `auto` for the frozen list
   *  (native scroll anchoring keeps position during prepend/streaming). */
  overflowAnchor: 'none' | 'auto';
  /** The message list itself (virtual or frozen). */
  list: ReactNode;
  /** Optional infinite-scroll sentinels (frozen viewer). */
  topSentinel?: ReactNode;
  bottomSentinel?: ReactNode;
  compact: boolean;
  className?: string;
  // Chrome data
  /** The loaded messages: a factory card newer than all of them shows below the status. */
  messages: MessageStreamProps['messages'];
  lastUserMessage?: MessageStreamProps['lastUserMessage'];
  pagination: MessageStreamProps['pagination'];
  status: string;
  waitingReason: MessageStreamProps['waitingReason'];
  pendingPermission: MessageStreamProps['pendingPermission'];
  pendingPermissionRequest: MessageStreamProps['pendingPermissionRequest'];
  permissionApprovalCapability: MessageStreamProps['permissionApprovalCapability'];
  permissionRecoveryReason: MessageStreamProps['permissionRecoveryReason'];
  isRunning: boolean;
  isExternal: boolean;
  completedAt?: string | null;
  copyThreadId?: string;
  resultInfo: MessageStreamProps['resultInfo'];
  model: string;
  permissionMode: string;
  promptSelectionRef?: MessageStreamProps['promptSelectionRef'];
  onSend: MessageStreamProps['onSend'];
  onPermissionApprove: () => void;
  onPermissionAlwaysAllow: () => void;
  onPermissionDeny: () => void;
  onPermissionDecision: MessageStreamProps['onPermissionDecision'];
  footer?: ReactNode;
}

/**
 * Presentational shell shared by the virtual and frozen message streams: the
 * scroll viewport, top-aligned content stack (pagination chrome,
 * the list, status tail, prompt spacer) and the sticky bottom dock. The two
 * viewers differ only in their scroll behavior (which hook fills the refs), the
 * `overflowAnchor` mode, the `list` node, and the optional sentinels — so the
 * DOM stays identical for the virtual path.
 */
export function MessageStreamShell({
  t,
  scrollViewportRef,
  contentStackRef,
  scrollDownRef,
  scrollToBottom,
  promptPinSpacerHeight,
  overflowAnchor,
  list,
  topSentinel,
  bottomSentinel,
  compact,
  className,
  messages,
  lastUserMessage,
  pagination,
  status,
  waitingReason,
  pendingPermission,
  pendingPermissionRequest,
  permissionApprovalCapability,
  permissionRecoveryReason,
  isRunning,
  isExternal,
  resultInfo,
  completedAt,
  copyThreadId,
  model,
  permissionMode,
  promptSelectionRef,
  onSend,
  onPermissionApprove,
  onPermissionAlwaysAllow,
  onPermissionDeny,
  onPermissionDecision,
  footer,
}: MessageStreamShellProps) {
  const dockRef = useRef<HTMLDivElement>(null);
  useTurnEndHover(contentStackRef);
  useReportOpenFit({
    threadId: copyThreadId,
    scrollViewportRef,
    messageCount: messages?.length ?? 0,
    pagination,
    compact,
  });
  const showAuthRecovery = copyThreadId && !isRunning && !isExternal;
  return (
    <div
      className={scrollerClass({ className, compact, overflowAnchor })}
      // Focusable, not a tab stop: a column with no prompt takes focus here (use-column-focus-request).
      tabIndex={-1}
      ref={scrollViewportRef}
      {...{ [REVEAL_SCROLLER_ATTR]: '' }}
    >
      <PaginationBar pagination={pagination} />
      <TooltipCoverScope cover={dockRef}>
        <div
          ref={contentStackRef}
          // The top padding is the offset a user card sticks at (STUCK_USER_ROW's
          // top-3): the first card starts where it stays while the list scrolls.
          className={cn(
            'mx-auto w-full min-w-0 max-w-3xl space-y-4 px-4 pt-3 pb-4',
            compact && 'space-y-2 px-2 py-2',
          )}
        >
          {/* Message list wrapper keeps the virtualizer scroll-margin observer stable.
              The sentinel is inside it, so the stack puts no gap above the first row. */}
          <div>
            {topSentinel}
            {list}
          </div>

          {bottomSentinel}

          {showAuthRecovery && <ProviderAuthRecovery threadId={copyThreadId} />}

          <MessageStreamStatusTail
            status={status}
            waitingReason={waitingReason}
            pendingPermission={pendingPermission}
            pendingPermissionRequest={pendingPermissionRequest}
            permissionApprovalCapability={permissionApprovalCapability}
            permissionRecoveryReason={permissionRecoveryReason}
            isRunning={isRunning}
            isExternal={isExternal}
            compact={compact}
            resultInfo={resultInfo}
            completedAt={completedAt}
            turnStartedAt={lastUserMessage?.timestamp}
            turnId={lastUserMessage?.id}
            copyThreadId={copyThreadId}
            model={model}
            permissionMode={permissionMode}
            effort={lastUserMessage?.effort}
            promptSelectionRef={promptSelectionRef}
            t={t}
            onSend={onSend}
            onPermissionApprove={onPermissionApprove}
            onPermissionAlwaysAllow={onPermissionAlwaysAllow}
            onPermissionDeny={onPermissionDeny}
            onPermissionDecision={onPermissionDecision}
          />

          {/* The factory run's newest cards; older ones sit among the messages. */}
          <TrailingFactoryCards
            threadId={copyThreadId}
            messages={messages}
            agentRunning={isRunning}
          />

          {/* Prompt pin spacer (full mode only) */}
          <PromptPinSpacer compact={compact} height={promptPinSpacerHeight} />
        </div>
      </TooltipCoverScope>

      {/* Spacer keeps the conversation top-aligned and the dock at the bottom */}
      <div className="grow" aria-hidden="true" />

      {/* Sticky bottom dock: scroll-to-bottom button + footer (PromptInput) */}
      <div ref={dockRef} className="bg-background sticky bottom-0 z-30">
        {/* Scroll to bottom button */}
        <div ref={scrollDownRef} className="relative hidden">
          <button
            type="button"
            onClick={scrollToBottom}
            data-testid="scroll-to-bottom"
            aria-label={t('thread.scrollToBottom', 'Scroll to bottom')}
            className="border-muted-foreground/40 bg-secondary text-muted-foreground hover:bg-muted absolute bottom-full left-1/2 mb-2 flex -translate-x-1/2 items-center gap-1 rounded-full border px-3 py-1.5 text-xs shadow-md transition-colors"
          >
            <ArrowDown className="icon-xs" />
            {t('thread.scrollToBottom', 'Scroll to bottom')}
          </button>
        </div>
        {/* Running commands stay in sight while the conversation scrolls. */}
        <ThreadCommandsDock threadId={copyThreadId} compact={compact} />
        {footer}
      </div>
    </div>
  );
}

function scrollerClass({
  className,
  compact,
  overflowAnchor,
}: Pick<MessageStreamShellProps, 'className' | 'compact' | 'overflowAnchor'>) {
  return cn(
    'flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto',
    className,
    // Last, so they win over a caller's className as the inline style did.
    '[contain:layout_style] overscroll-y-contain outline-none',
    !compact && '[scrollbar-gutter:stable]',
    overflowAnchor === 'none' ? '[overflow-anchor:none]' : '[overflow-anchor:auto]',
  );
}

function PaginationBar({ pagination }: Pick<MessageStreamShellProps, 'pagination'>) {
  return (
    <LoadingMoreBar
      loading={pagination?.loadingMore ?? false}
      edge="top"
      testId="message-stream-loading-more"
    />
  );
}

function PromptPinSpacer({ compact, height }: { compact: boolean; height: number }) {
  if (compact || height <= 0) return null;
  return (
    <div
      aria-hidden="true"
      className="h-[var(--prompt-pin-spacer-height)]"
      style={{ '--prompt-pin-spacer-height': `${height}px` }}
    />
  );
}
