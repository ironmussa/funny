import { useTranslation } from 'react-i18next';

import { MemoizedMessageList } from './MemoizedMessageList';
import type { MessageStreamProps } from './message-stream-types';
import { MessageStreamShell } from './MessageStreamShell';
import { useMessageStreamList } from './use-message-stream-list';
import { useMessageStreamScroll } from './use-message-stream-scroll';

/**
 * Virtual viewer container: the TanStack Virtual `MemoizedMessageList` plus its
 * manual-anchoring scroll hook, rendered through the shared shell. The app no
 * longer renders it: `MessageStream` is the frozen viewer. It stays for its
 * tests and the renderer benchmark until the virtual list is removed.
 */
export function VirtualMessageStream(props: MessageStreamProps) {
  const {
    threadId,
    status,
    messages,
    lastUserMessage,
    initInfo,
    resultInfo,
    completedAt,
    waitingReason,
    pendingPermission,
    pendingPermissionRequest,
    permissionApprovalCapability,
    permissionRecoveryReason,
    isExternal = false,
    onSend,
    onPermissionDecision,
    model = '',
    permissionMode = '',
    promptSelectionRef,
    pagination,
    onVisibleMessageChange,
    compact = false,
    footer,
    className,
  } = props;

  const { t } = useTranslation();
  const isRunning = status === 'running';

  const {
    contentStackRef,
    messageListRef,
    promptPinSpacerHeight,
    scrollDownRef,
    scrollToBottom,
    scrollViewportRef,
  } = useMessageStreamScroll({
    threadId,
    status,
    messages,
    waitingReason,
    pagination,
    compact,
    initInfo,
    onVisibleMessageChange,
  });

  const { listProps, handlePermissionApprove, handlePermissionAlwaysAllow, handlePermissionDeny } =
    useMessageStreamList(props, { messageListRef, scrollViewportRef, scrollToBottom });
  const list = <MemoizedMessageList key={threadId} {...listProps} />;

  return (
    <MessageStreamShell
      t={t}
      scrollViewportRef={scrollViewportRef}
      contentStackRef={contentStackRef}
      scrollDownRef={scrollDownRef}
      scrollToBottom={scrollToBottom}
      promptPinSpacerHeight={promptPinSpacerHeight}
      overflowAnchor="none"
      list={list}
      compact={compact}
      className={className}
      messages={messages}
      lastUserMessage={lastUserMessage}
      pagination={pagination}
      status={status}
      waitingReason={waitingReason}
      pendingPermission={pendingPermission}
      pendingPermissionRequest={pendingPermissionRequest}
      permissionApprovalCapability={permissionApprovalCapability}
      permissionRecoveryReason={permissionRecoveryReason}
      isRunning={isRunning}
      isExternal={isExternal}
      resultInfo={resultInfo}
      completedAt={completedAt}
      copyThreadId={threadId}
      model={model}
      permissionMode={permissionMode}
      promptSelectionRef={promptSelectionRef}
      onSend={onSend}
      onPermissionApprove={handlePermissionApprove}
      onPermissionAlwaysAllow={handlePermissionAlwaysAllow}
      onPermissionDeny={handlePermissionDeny}
      onPermissionDecision={onPermissionDecision}
      footer={footer}
    />
  );
}
