import {
  attachClosestEdge,
  extractClosestEdge,
} from '@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge';
import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine';
import {
  draggable,
  dropTargetForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { useEffect, useRef, useState } from 'react';

const QUEUE_DRAG_TYPE = 'queued-message';

type Edge = 'top' | 'bottom';

interface UseQueueReorderParams {
  messageId: string;
  threadId: string;
  /** Off while the message is edited, and for a queue with nothing to reorder. */
  enabled: boolean;
  onDrop: (drop: { movedId: string; targetId: string; edge: Edge }) => void;
}

/**
 * Lets the user drag a queued message above or below another of the same
 * thread (the grid shows several queues at once). `edge` is where the dragged
 * message would land.
 */
export function useQueueReorder({ messageId, threadId, enabled, onDrop }: UseQueueReorderParams) {
  const rowRef = useRef<HTMLDivElement>(null);
  const onDropRef = useRef(onDrop);
  const [isDragging, setIsDragging] = useState(false);
  const [edge, setEdge] = useState<Edge | null>(null);

  useEffect(() => {
    onDropRef.current = onDrop;
  }, [onDrop]);

  useEffect(() => {
    const row = rowRef.current;
    if (!enabled || !row) return;
    const edgeOf = (data: Parameters<typeof extractClosestEdge>[0]): Edge =>
      extractClosestEdge(data) === 'top' ? 'top' : 'bottom';
    return combine(
      draggable({
        element: row,
        getInitialData: () => ({ type: QUEUE_DRAG_TYPE, messageId, threadId }),
        onDragStart: () => setIsDragging(true),
        onDrop: () => setIsDragging(false),
      }),
      dropTargetForElements({
        element: row,
        canDrop: ({ source }) =>
          source.data.type === QUEUE_DRAG_TYPE &&
          source.data.threadId === threadId &&
          source.data.messageId !== messageId,
        getData: ({ input, element }) =>
          attachClosestEdge({}, { input, element, allowedEdges: ['top', 'bottom'] }),
        onDrag: ({ self }) => setEdge(edgeOf(self.data)),
        onDragLeave: () => setEdge(null),
        onDrop: ({ self, source }) => {
          setEdge(null);
          onDropRef.current({
            movedId: String(source.data.messageId),
            targetId: messageId,
            edge: edgeOf(self.data),
          });
        },
      }),
    );
  }, [messageId, threadId, enabled]);

  return { rowRef, isDragging, edge };
}
