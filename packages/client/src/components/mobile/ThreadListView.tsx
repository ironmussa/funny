import type { Project, Thread } from '@funny/shared';
import { ArrowLeft, Search, Settings, SquarePen } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ThreadFilterButton } from '@/components/mobile/ThreadFilterButton';
import { ThreadItem } from '@/components/sidebar/ThreadItem';
import { Button } from '@/components/ui/button';
import { VirtualThreadList } from '@/components/VirtualThreadList';
import { useGitStatusForThread } from '@/data/git-status/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useProjectListTotals } from '@/data/threads/hooks';
import { useThreadsForProject } from '@/lib/thread-selectors';
import { whilePending } from '@/lib/while-pending';
import {
  useMobileThreadFilterStore,
  type MobileThreadFilter,
} from '@/stores/mobile-thread-filter-store';
import { useThreadStore } from '@/stores/thread-store';

interface Props {
  projectId: string;
  onBack: () => void;
  onSelectThread: (threadId: string) => void;
  onNewThread: () => void;
  onSearch: () => void;
  onSettings: () => void;
}

function matchesFilter(thread: Thread, filter: MobileThreadFilter): boolean {
  if (thread.archived) return false;
  return filter === 'all' || (thread.stage === 'done') === (filter === 'done');
}

/** The next pages of the project's list: the server answers it one page at a time. */
function useMoreThreads(projectId: string, loadedCount: number) {
  const total = useProjectListTotals()[projectId] ?? 0;
  const loadMoreThreads = useThreadStore((s) => s.loadMoreThreads);
  const [loadingMore, setLoadingMore] = useState(false);
  // A page that failed or brought nothing new is not asked for again in a loop.
  const askedAt = useRef(-1);
  const loadMore = useCallback(() => {
    if (askedAt.current === loadedCount) return;
    askedAt.current = loadedCount;
    void whilePending(setLoadingMore, () => loadMoreThreads(projectId));
  }, [projectId, loadedCount, loadMoreThreads]);
  return { hasMore: loadedCount < total, loadingMore, loadMore };
}

export function ThreadListView({
  projectId,
  onBack,
  onSelectThread,
  onNewThread,
  onSearch,
  onSettings,
}: Props) {
  const { t } = useTranslation();
  const projects = useProjects();
  const loadThreadsForProject = useThreadStore((s) => s.loadThreadsForProject);
  const threads = useThreadsForProject(projectId);

  const filter = useMobileThreadFilterStore((s) => s.filter);
  const { hasMore, loadingMore, loadMore } = useMoreThreads(projectId, threads.length);

  const project = projects.find((p) => p.id === projectId);

  useEffect(() => {
    loadThreadsForProject(projectId);
  }, [projectId, loadThreadsForProject]);

  const sortedThreads = [...threads]
    .filter((th) => matchesFilter(th, filter))
    .sort((a, b) => {
      const runningStatuses = ['running', 'waiting'];
      const aRunning = runningStatuses.includes(a.status) ? 0 : 1;
      const bRunning = runningStatuses.includes(b.status) ? 0 : 1;
      if (aRunning !== bRunning) return aRunning - bRunning;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

  // An empty list has no end to scroll to, so it asks for the next page itself.
  const isEmpty = sortedThreads.length === 0;
  useEffect(() => {
    if (isEmpty && hasMore && !loadingMore) loadMore();
  }, [isEmpty, hasMore, loadingMore, loadMore]);

  const emptyMessage =
    threads.length === 0
      ? t('sidebar.noThreads', 'No threads yet. Create one to start.')
      : t('sidebar.noThreadsForFilter', 'No threads match this filter');

  return (
    <>
      <header className="border-border flex h-9 shrink-0 items-center gap-2 border-b px-4">
        <button
          onClick={onBack}
          aria-label={t('common.back', 'Back')}
          className="hover:bg-accent -ml-1 rounded p-1"
        >
          <ArrowLeft className="icon-lg" />
        </button>
        <h1 className="flex-1 truncate text-base font-semibold">{project?.name ?? 'Project'}</h1>
        <Button
          variant="ghost"
          size="icon"
          onClick={onSearch}
          aria-label={t('sidebar.search', 'Search')}
          data-testid="mobile-thread-search"
        >
          <Search className="icon-lg" />
        </Button>
        <ThreadFilterButton />
        <Button
          variant="ghost"
          size="icon"
          onClick={onNewThread}
          aria-label={t('sidebar.newThread', 'New thread')}
          data-testid="mobile-thread-new"
        >
          <SquarePen className="icon-lg" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          onClick={onSettings}
          aria-label={t('settings.title', 'Settings')}
          data-testid="mobile-thread-settings"
        >
          <Settings className="icon-lg" />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col px-3 py-2">
        <VirtualThreadList
          threads={sortedThreads}
          search=""
          emptyMessage={emptyMessage}
          searchEmptyMessage={emptyMessage}
          hasMore={hasMore}
          loadingMore={loadingMore}
          onEndReached={loadMore}
          onThreadClick={(thread) => onSelectThread(thread.id)}
          renderItem={(thread) => (
            <MobileThreadItem thread={thread} project={project} onSelectThread={onSelectThread} />
          )}
        />
      </div>
    </>
  );
}

function MobileThreadItem({
  thread,
  project,
  onSelectThread,
}: {
  thread: Thread;
  project?: Project;
  onSelectThread: (threadId: string) => void;
}) {
  const gitStatus = useGitStatusForThread(thread);
  const pinThread = useThreadStore((s) => s.pinThread);

  return (
    <ThreadItem
      thread={thread}
      projectPath={project?.path ?? ''}
      subtitle={project?.name}
      projectColor={project?.color}
      gitStatus={gitStatus}
      isSelected={false}
      hideActions
      onSelect={() => onSelectThread(thread.id)}
      onPin={() => pinThread(thread.id, thread.projectId, !thread.pinned)}
    />
  );
}
