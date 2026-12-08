/** Selected thread: header, transcript and controls. */

import { ConversationRow } from '@funny/gpuix-ui/conversation';
import { StatusCard } from '@funny/gpuix-ui/status-card';
import { ThreadHeader } from '@funny/gpuix-ui/thread-header';
import { memo, useCallback, useMemo, useState } from 'react';

import type { NativeApplicationServices } from '../application';
import { nativeRenderingModeLabel } from '../diagnostic-mode';
import { createThreadRenderItems } from '../thread-render-items';
import {
  selectProjectName,
  selectThreadRecord,
  selectThreadRun,
  selectThreadWorkspaceData,
} from '../thread-render-selectors';
import { threadDisplayTitle } from '../thread-title';
import {
  NativeButton,
  selectSelectedThreadId,
  useNativeColors,
  useRealtimeState,
  useStoreValue,
} from './hooks';
import { ThreadControls } from './thread-controls';
import { ThreadTranscript } from './thread-transcript';

export const SelectedThreadHeader = memo(function SelectedThreadHeader({
  application,
  diagnostics,
  onResetFrameStats,
  onToggleRichContent,
  richContent,
  threadId,
}: {
  application: NativeApplicationServices;
  diagnostics: boolean;
  onResetFrameStats?: () => void;
  onToggleRichContent(): void;
  richContent: boolean;
  threadId: string;
}) {
  const thread = useStoreValue(
    application.navigationState,
    useCallback((navigation) => selectThreadRecord(navigation, threadId), [threadId]),
  );
  const projectName = useStoreValue(
    application.navigationState,
    useCallback(
      (navigation) => selectProjectName(navigation, thread?.projectId),
      [thread?.projectId],
    ),
  );
  const run = useStoreValue(
    application.workspaceState,
    useCallback((workspace) => selectThreadRun(workspace, threadId), [threadId]),
  );
  const realtime = useRealtimeState(application);
  return (
    <ThreadHeader
      title={threadDisplayTitle(thread?.title, 'Thread')}
      metadata={`${thread?.projectId ? (projectName ?? 'Project') : 'Scratch'} · ${run?.status ?? thread?.status ?? 'idle'} · ${realtime.phase}`}
      actions={
        diagnostics ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              alignItems: 'center',
              gap: 5,
            }}
          >
            <NativeButton
              testId="rich-content-toggle"
              variant="ghost"
              size="small"
              onPress={onToggleRichContent}
            >
              <text>{nativeRenderingModeLabel(richContent)}</text>
            </NativeButton>
            {onResetFrameStats ? (
              <NativeButton
                testId="frame-stats-reset"
                variant="ghost"
                size="small"
                onPress={onResetFrameStats}
              >
                <text>Reset stats</text>
              </NativeButton>
            ) : null}
          </div>
        ) : undefined
      }
    />
  );
});

/** A thread's conversation: its transcript, or the state that stands in for it. */
export const SelectedThreadContent = memo(function SelectedThreadContent({
  application,
  onHistoryList,
  richContent,
  scrollbarTestId,
  threadId,
}: {
  application: NativeApplicationServices;
  onHistoryList?: (id: number | null) => void;
  richContent: boolean;
  scrollbarTestId?: string;
  threadId: string;
}) {
  const data = useStoreValue(
    application.workspaceState,
    useCallback((workspace) => selectThreadWorkspaceData(workspace, threadId), [threadId]),
  );
  const realtime = useRealtimeState(application);
  const renderItems = useMemo(
    () => createThreadRenderItems(data?.messageIds ?? [], data?.toolCallIdsByMessage ?? {}),
    [data?.messageIds, data?.toolCallIdsByMessage],
  );
  return (
    <>
      {realtime.phase === 'disconnected' || realtime.phase === 'error' ? (
        <ConversationRow style={{ paddingLeft: 16, paddingRight: 16 }}>
          <StatusCard
            title="Connection interrupted"
            detail={realtime.error ?? 'Reconnecting…'}
            status="disconnected"
            tone="danger"
          />
        </ConversationRow>
      ) : null}
      {data?.error ? (
        <ConversationRow style={{ paddingLeft: 16, paddingRight: 16 }}>
          <StatusCard title="Unable to load thread" detail={data.error} tone="danger">
            <NativeButton
              size="small"
              onPress={() => {
                void application.data.loadThread(threadId);
              }}
            >
              <text>Retry</text>
            </NativeButton>
          </StatusCard>
        </ConversationRow>
      ) : data?.loading && data.messageIds.length === 0 ? (
        <ConversationRow>
          <StatusCard title="Loading thread…" status="pending" />
        </ConversationRow>
      ) : !data || data.messageIds.length === 0 ? (
        <ConversationRow>
          <StatusCard title="This thread has no messages" detail="Send a message to begin." />
        </ConversationRow>
      ) : (
        <ThreadTranscript
          key={threadId}
          application={application}
          data={data}
          onHistoryList={onHistoryList}
          renderItems={renderItems}
          richContent={richContent}
          scrollbarTestId={scrollbarTestId}
          threadId={threadId}
        />
      )}
    </>
  );
});

const SelectedThreadView = memo(function SelectedThreadView({
  application,
  diagnostics,
  onHistoryList,
  onResetFrameStats,
  threadId,
}: {
  application: NativeApplicationServices;
  diagnostics: boolean;
  onHistoryList?: (id: number | null) => void;
  onResetFrameStats?: () => void;
  threadId: string;
}) {
  const [richContent, setRichContent] = useState(true);
  const toggleRichContent = useCallback(() => setRichContent((current) => !current), []);
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        flexGrow: 1,
        minWidth: 0,
        height: '100%',
      }}
    >
      <SelectedThreadHeader
        application={application}
        diagnostics={diagnostics}
        onResetFrameStats={onResetFrameStats}
        onToggleRichContent={toggleRichContent}
        richContent={richContent}
        threadId={threadId}
      />
      <SelectedThreadContent
        application={application}
        onHistoryList={onHistoryList}
        richContent={richContent}
        threadId={threadId}
      />
      <ThreadControls threadId={threadId} application={application} />
    </div>
  );
});

export const ThreadView = memo(function ThreadView({
  application,
  diagnostics,
  onHistoryList,
  onResetFrameStats,
}: {
  application: NativeApplicationServices;
  diagnostics: boolean;
  onHistoryList?: (id: number | null) => void;
  onResetFrameStats?: () => void;
}) {
  const colors = useNativeColors();
  const threadId = useStoreValue(application.workspaceState, selectSelectedThreadId);
  if (!threadId)
    return (
      <div style={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center' }}>
        <text style={{ color: colors.muted }}>Select a thread.</text>
      </div>
    );
  return (
    <SelectedThreadView
      application={application}
      diagnostics={diagnostics}
      onHistoryList={onHistoryList}
      onResetFrameStats={onResetFrameStats}
      threadId={threadId}
    />
  );
});
