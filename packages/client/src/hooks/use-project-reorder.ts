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

import { readProjects } from '@/data/projects/read';
import { orderAfterDrop } from '@/lib/project-order';
import { useProjectOrderStore } from '@/stores/project-order-store';

/** The drag of a project of the thread list by its header. */
export const PROJECT_DRAG_TYPE = 'sidebar-project';

/**
 * Lets the user drag a project of the thread list by its header (`headerRef`)
 * and drop it above or below another (`groupRef`, its threads included).
 * `edge` is where the dragged project would land. Off for a group that has no
 * place of its own (Quick Chats is always last).
 */
export function useProjectReorder(projectId: string, enabled: boolean) {
  const groupRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [edge, setEdge] = useState<'top' | 'bottom' | null>(null);

  useEffect(() => {
    const group = groupRef.current;
    const header = headerRef.current;
    if (!enabled || !group || !header) return;
    const edgeOf = (data: Parameters<typeof extractClosestEdge>[0]) =>
      extractClosestEdge(data) === 'top' ? 'top' : 'bottom';
    return combine(
      draggable({
        element: header,
        getInitialData: () => ({ type: PROJECT_DRAG_TYPE, projectId }),
        onDragStart: () => setIsDragging(true),
        onDrop: () => setIsDragging(false),
      }),
      dropTargetForElements({
        element: group,
        canDrop: ({ source }) =>
          source.data.type === PROJECT_DRAG_TYPE && source.data.projectId !== projectId,
        getData: ({ input, element }) =>
          attachClosestEdge({}, { input, element, allowedEdges: ['top', 'bottom'] }),
        onDrag: ({ self }) => setEdge(edgeOf(self.data)),
        onDragLeave: () => setEdge(null),
        onDrop: ({ self, source }) => {
          setEdge(null);
          const { order, setOrder } = useProjectOrderStore.getState();
          setOrder(
            orderAfterDrop(readProjects(), order, {
              movedId: String(source.data.projectId),
              targetId: projectId,
              edge: edgeOf(self.data),
            }),
          );
        },
      }),
    );
  }, [projectId, enabled]);

  return { groupRef, headerRef, isDragging, edge };
}
