import { autoScrollForElements } from '@atlaskit/pragmatic-drag-and-drop-auto-scroll/element';
import { dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import type { Project, Thread, ThreadStage } from '@funny/shared';
import {
  type ComponentProps,
  type ComponentType,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { KanbanColumnSurface } from '@/components/kanban/KanbanColumnHeader';
import { LoadMoreSentinel } from '@/components/LoadMoreSentinel';
import { useGitStatuses } from '@/data/git-status/hooks';

import { KanbanCard } from './KanbanCard';

interface Props {
  stage: ThreadStage;
  threads: Thread[];
  projectInfoById?: Record<string, { name: string; color?: string; path?: string }>;
  onDelete: (thread: Thread) => void;
  onArchive: (thread: Thread) => void;
  projectId?: string;
  projects: Project[];
  onAddThread: (projectId: string, stage: ThreadStage) => void;
  search?: string;
  caseSensitive?: boolean;
  cardComponent?: ComponentType<ComponentProps<typeof KanbanCard> & { caseSensitive?: boolean }>;
  contentSnippets?: Map<string, string>;
  highlightThreadId?: string;
  /** The server has more threads of this stage than `threads`. */
  hasMoreOnServer?: boolean;
  loadingMore?: boolean;
  onLoadMore?: (stage: ThreadStage) => void;
}

/** Enough to fill a column: every card here is drawn before the board shows. */
const FIRST_CARDS = 10;
const CARDS_PER_STEP = 20;

/** The loaded cards a column shows: some at a time, always up to the highlighted one. */
function useRevealedThreads(threads: Thread[], key: string, highlightThreadId?: string) {
  const [pagination, setPagination] = useState({ key, visibleCount: FIRST_CARDS });
  const storedVisibleCount = pagination.key === key ? pagination.visibleCount : FIRST_CARDS;
  const highlightedIndex = highlightThreadId
    ? threads.findIndex((thread) => thread.id === highlightThreadId)
    : -1;
  const visibleCount = Math.max(storedVisibleCount, highlightedIndex + 1);
  if (pagination.key !== key || pagination.visibleCount !== visibleCount) {
    setPagination({ key, visibleCount });
  }

  const visibleThreads = useMemo(() => threads.slice(0, visibleCount), [threads, visibleCount]);
  const showMore = () =>
    setPagination((prev) => ({
      key,
      visibleCount: (prev.key === key ? prev.visibleCount : FIRST_CARDS) + CARDS_PER_STEP,
    }));
  return { visibleThreads, hasHidden: threads.length > visibleCount, showMore };
}

export const KanbanColumn = memo(function KanbanColumn({
  stage,
  threads,
  projectInfoById,
  onDelete,
  onArchive,
  projectId,
  projects,
  onAddThread,
  search,
  caseSensitive,
  cardComponent: Card = KanbanCard,
  contentSnippets,
  highlightThreadId,
  hasMoreOnServer = false,
  loadingMore = false,
  onLoadMore,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [isDraggedOver, setIsDraggedOver] = useState(false);
  const { visibleThreads, hasHidden, showMore } = useRevealedThreads(
    threads,
    `${projectId}:${search}`,
    highlightThreadId,
  );

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return dropTargetForElements({
      element: el,
      getData: () => ({ type: 'kanban-column', stage }),
      canDrop: ({ source }) => source.data.type === 'kanban-card',
      onDragEnter: () => setIsDraggedOver(true),
      onDragLeave: () => setIsDraggedOver(false),
      onDrop: () => setIsDraggedOver(false),
    });
  }, [stage]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    return autoScrollForElements({ element: el });
  }, []);

  // Only the cards on screen: a board of every project used to ask each one whole.
  const statusByThread = useGitStatuses(visibleThreads);
  // Cards already loaded are revealed first; the server is asked once they ran out.
  const showNextPage = () => (hasHidden ? showMore() : onLoadMore?.(stage));

  return (
    <KanbanColumnSurface
      columnRef={ref}
      scrollRef={scrollRef}
      isDraggedOver={isDraggedOver}
      stage={stage}
      count={threads.length}
      hasMore={hasMoreOnServer}
      projectId={projectId}
      projects={projects}
      onAddThread={onAddThread}
    >
      <>
        {visibleThreads.map((thread) => (
          <Card
            key={thread.id}
            thread={thread}
            projectInfo={projectInfoById?.[thread.projectId]}
            onDelete={onDelete}
            onArchive={stage !== 'archived' ? onArchive : undefined}
            search={search}
            caseSensitive={caseSensitive}
            ghost={stage === 'archived'}
            contentSnippet={contentSnippets?.get(thread.id)}
            projectId={projectId}
            highlighted={thread.id === highlightThreadId}
            stage={stage}
            gitStatus={statusByThread[thread.id]}
          />
        ))}
        <LoadMoreSentinel
          hasMore={hasHidden || hasMoreOnServer}
          loading={!hasHidden && loadingMore}
          itemCount={visibleThreads.length}
          onLoadMore={showNextPage}
          testId={`kanban-load-more-${stage}`}
          padded
        />
      </>
    </KanbanColumnSurface>
  );
});
