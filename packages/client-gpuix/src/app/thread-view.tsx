/** Selected thread: header, transcript and controls. */

import { ConversationRow } from '@funny/gpuix-ui/conversation';
import { StatusCard } from '@funny/gpuix-ui/status-card';
import { ThreadHeader } from '@funny/gpuix-ui/thread-header';
import { threadDisplayTitle } from '@funny/shared/thread-title';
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
import {
  NativeButton,
  selectSelectedThreadId,
  useNativeColors,
  useRealtimeState,
  useStoreValue,
} from './hooks';
import { ThreadControls } from './thread-controls';
import { ThreadTranscript } from './thread-transcript';

/** What a thread's header shows: its record, its project's name and its run. */
export function useThreadHeaderRecord(application: NativeApplicationServices, threadId: string) {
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
  return { thread, projectName, run };
}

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
  const { thread, projectName, run } = useThreadHeaderRecord(application, threadId);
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
      <ConnectionInterruptedRow realtime={realtime} />
      {data && data.messageIds.length > 0 && !data.error ? (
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
      ) : (
        <ThreadContentPlaceholder application={application} data={data} threadId={threadId} />
      )}
    </>
  );
});

/** A card above the conversation while the realtime connection is down. */
function ConnectionInterruptedRow({ realtime }: { realtime: ReturnType<typeof useRealtimeState> }) {
  if (realtime.phase !== 'disconnected' && realtime.phase !== 'error') return null;
  return (
    <ConversationRow style={{ paddingLeft: 16, paddingRight: 16 }}>
      <StatusCard
        title="Connection interrupted"
        detail={realtime.error ?? 'Reconnecting…'}
        status="disconnected"
        tone="danger"
      />
    </ConversationRow>
  );
}

/** What stands in for a transcript: a load error, the loading card, or an empty thread. */
function ThreadContentPlaceholder({
  application,
  data,
  threadId,
}: {
  application: NativeApplicationServices;
  data: ReturnType<typeof selectThreadWorkspaceData>;
  threadId: string;
}) {
  if (data?.error) {
    return (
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
    );
  }
  if (data?.loading) {
    return (
      <ConversationRow>
        <StatusCard title="Loading thread…" status="pending" />
      </ConversationRow>
    );
  }
  return (
    <ConversationRow>
      <StatusCard title="This thread has no messages" detail="Send a message to begin." />
    </ConversationRow>
  );
}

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
