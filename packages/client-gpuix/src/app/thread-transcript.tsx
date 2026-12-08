/** Virtualized transcript of the selected thread. */

import type { ThreadWorkspaceData } from '@funny/client-core';
import { ConversationRow } from '@funny/gpuix-ui/conversation';
import { scrollbarStyle } from '@funny/gpuix-ui/theme';
import { ScrollableVirtualList } from '@funny/gpuix-ui/virtual-list-scrollbar';
import {
  clampWindowStart,
  maximumWindowStart,
  shiftedWindowStartForItems,
  windowStartForVisibleRange,
} from '@funny/gpuix-ui/virtual-range';
import type { EventPayload } from '@gpuix/react';
import { memo, useCallback, useMemo, useState } from 'react';

import type { NativeApplicationServices } from '../application';
import type { ThreadRenderItem } from '../thread-render-items';
import { NativeButton, useNativeColors } from './hooks';
import { MessageRow, ToolCallBlock } from './message-row';

export const THREAD_RETAINED_WINDOW_SIZE = 120;
const THREAD_WINDOW_BUFFER = 40;
const THREAD_MAXIMUM_WINDOW_SIZE = 360;
/**
 * What a row not laid out yet is assumed to measure. Close to the real average
 * (collapsed tool calls are about 45px, short messages 60 to 120px): a far
 * larger guess made the list jump each time the retained range moved and those
 * rows were measured.
 */
const THREAD_ESTIMATED_ROW_HEIGHT = 80;

/**
 * The retained range size for `visibleCount` rows on screen: never smaller than
 * them plus a buffer on each side. Short rows (collapsed tool calls) fit 30 or
 * more on a screen; a range that cannot hold them with its buffers moves on
 * every scroll event, each move shifts the list, and the list flickers. The
 * range only grows, so it does not shrink back and forth either.
 */
export function retainedWindowSizeFor(currentSize: number, visibleCount: number): number {
  const needed = visibleCount + 2 * THREAD_WINDOW_BUFFER + 4;
  return Math.min(THREAD_MAXIMUM_WINDOW_SIZE, Math.max(currentSize, needed));
}

/** How close the visible rows may come to an edge of the retained range before it moves. */
const THREAD_WINDOW_EDGE = 12;

type ThreadTranscriptItem =
  | ThreadRenderItem
  | {
      id: 'load-older';
      key: 'load-older';
      kind: 'load-older';
    };

const LOAD_OLDER_ITEM: ThreadTranscriptItem = {
  id: 'load-older',
  key: 'load-older',
  kind: 'load-older',
};

export const ThreadTranscript = memo(function ThreadTranscript({
  application,
  data,
  onHistoryList,
  renderItems,
  richContent,
  scrollbarTestId = 'conversation-scrollbar',
  threadId,
}: {
  application: NativeApplicationServices;
  data: ThreadWorkspaceData;
  onHistoryList?: (id: number | null) => void;
  renderItems: readonly ThreadRenderItem[];
  richContent: boolean;
  /** Unique per transcript: the grid shows several at once. */
  scrollbarTestId?: string;
  threadId: string;
}) {
  const colors = useNativeColors();
  const loadFullToolOutput = useCallback(
    (toolCallId: string) => application.data.loadToolCallOutput(threadId, toolCallId),
    [application, threadId],
  );
  const items = useMemo<ThreadTranscriptItem[]>(
    () => (data.hasMore ? [LOAD_OLDER_ITEM, ...renderItems] : [...renderItems]),
    [data.hasMore, renderItems],
  );
  // followsTail and the range size live in state, next to the retained range they move.
  const [retainedState, setRetainedState] = useState(() => ({
    items,
    start: maximumWindowStart(items.length, THREAD_RETAINED_WINDOW_SIZE),
    followsTail: true,
    size: THREAD_RETAINED_WINDOW_SIZE,
  }));
  const windowSize = retainedState.size;
  let currentRetainedState = retainedState;
  if (retainedState.items !== items) {
    const shiftedStart = shiftedWindowStartForItems(
      retainedState.start,
      retainedState.items,
      items,
    );
    currentRetainedState = {
      items,
      followsTail: retainedState.followsTail,
      size: windowSize,
      start: retainedState.followsTail
        ? maximumWindowStart(items.length, windowSize)
        : clampWindowStart(shiftedStart, items.length, windowSize),
    };
    setRetainedState(currentRetainedState);
  }
  const effectiveWindowStart = currentRetainedState.followsTail
    ? maximumWindowStart(items.length, windowSize)
    : clampWindowStart(currentRetainedState.start, items.length, windowSize);
  const retainedItems = items.slice(effectiveWindowStart, effectiveWindowStart + windowSize);
  const updateRetainedWindow = useCallback(
    (event: EventPayload) => {
      const visibleStart = Math.max(0, Math.floor(event.startIndex ?? 0));
      const visibleEnd = Math.max(visibleStart + 1, Math.ceil(event.endIndex ?? visibleStart + 1));
      setRetainedState((current) => {
        const size = retainedWindowSizeFor(current.size, visibleEnd - visibleStart);
        return {
          items,
          followsTail: visibleEnd >= items.length - 1,
          size,
          start: windowStartForVisibleRange({
            currentStart: current.items === items ? current.start : effectiveWindowStart,
            itemCount: items.length,
            windowSize: size,
            buffer: THREAD_WINDOW_EDGE,
            visibleStart,
            visibleEnd,
          }),
        };
      });
    },
    [effectiveWindowStart, items],
  );

  return (
    <ScrollableVirtualList
      onListId={onHistoryList}
      scrollbarTestId={scrollbarTestId}
      alignment="bottom"
      followTail
      itemCount={items.length}
      windowStart={effectiveWindowStart}
      onVisibleRange={updateRetainedWindow}
      overdraw={360}
      estimatedItemHeight={THREAD_ESTIMATED_ROW_HEIGHT}
      role="log"
      aria-label="Conversation"
      style={{
        flexGrow: 1,
        minHeight: 0,
        width: '100%',
        backgroundColor: colors.background,
        ...scrollbarStyle(colors),
      }}
    >
      {retainedItems.map((item) => {
        if (item.kind === 'load-older') {
          return (
            <ConversationRow key={item.key}>
              <NativeButton
                variant="ghost"
                size="small"
                onPress={() => {
                  void application.data.loadOlder(threadId);
                }}
                disabled={data.loading}
              >
                <text>{data.loading ? 'Loading…' : 'Load older messages'}</text>
              </NativeButton>
            </ConversationRow>
          );
        }
        if (item.kind === 'message') {
          return (
            <MessageRow
              key={item.key}
              message={data.messagesById[item.id]}
              messageId={item.id}
              richContent={richContent}
            />
          );
        }
        const toolCall = data.toolCallsById[item.id];
        return toolCall ? (
          <ToolCallBlock
            key={item.key}
            onLoadFullOutput={loadFullToolOutput}
            richContent={richContent}
            toolCall={toolCall}
          />
        ) : null;
      })}
    </ScrollableVirtualList>
  );
});
