import type { RefObject } from 'react';

import { ScrollArea } from '@/components/ui/scroll-area';

import { ThreadList } from './ThreadList';

interface Props {
  scrollRef: RefObject<HTMLDivElement | null>;
  onRenameThread: (projectId: string, threadId: string, newTitle: string) => void;
  onArchiveThread: (
    threadId: string,
    projectId: string,
    title: string,
    isWorktree: boolean,
  ) => void;
  onDeleteThread: (threadId: string, projectId: string, title: string, isWorktree: boolean) => void;
  onDeleteProject: (projectId: string, name: string) => void;
}

/**
 * The thread list's pane: the groups of the projects in scope (Pinned,
 * Activity, then the threads recently moved to done), each with its own
 * collapsible header, in one scroll area filling the sidebar.
 */
export function SidebarThreadsSection({
  scrollRef,
  onRenameThread,
  onArchiveThread,
  onDeleteThread,
  onDeleteProject,
}: Props) {
  return (
    <div className="flex min-h-20 flex-1 flex-col contain-paint">
      <ScrollArea
        viewportRef={scrollRef}
        edgeFade
        className="relative min-h-0 flex-1"
        viewportProps={{ className: 'px-2 pt-1 pb-2' }}
      >
        <ThreadList
          onRenameThread={onRenameThread}
          onArchiveThread={onArchiveThread}
          onDeleteThread={onDeleteThread}
          onDeleteProject={onDeleteProject}
        />
        <ThreadList
          variant="done"
          onRenameThread={onRenameThread}
          onArchiveThread={onArchiveThread}
          onDeleteThread={onDeleteThread}
          onDeleteProject={onDeleteProject}
        />
      </ScrollArea>
    </div>
  );
}
