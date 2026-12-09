import { ChevronRight } from 'lucide-react';
import { useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';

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
}

/**
 * The "Activity" pane of the thread list: the most recent threads of the
 * projects in scope, then the ones recently moved to done, in its own scroll
 * area filling the sidebar.
 */
export function SidebarThreadsSection({
  scrollRef,
  onRenameThread,
  onArchiveThread,
  onDeleteThread,
}: Props) {
  const { t } = useTranslation();
  const [isExpanded, setIsExpanded] = useState(true);

  return (
    <Collapsible
      open={isExpanded}
      onOpenChange={setIsExpanded}
      className={cn('flex shrink-0 flex-col contain-paint', isExpanded && 'min-h-20 flex-1')}
    >
      <CollapsibleTrigger asChild>
        <button
          type="button"
          data-testid="sidebar-activity-toggle"
          className={cn(
            'group/activity focus-visible:ring-sidebar-ring mx-2 flex items-center gap-1 rounded-md px-2 pb-2 pt-3 text-left cursor-pointer select-none focus:outline-hidden focus-visible:ring-1 focus-visible:ring-inset',
            'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
          )}
        >
          <ChevronRight className={cn('icon-sm', isExpanded && 'rotate-90')} />
          <h2 className="text-xs font-semibold tracking-wider uppercase">
            {t('sidebar.threadsTitle')}
          </h2>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex min-h-0 flex-1 flex-col">
        <ScrollArea
          viewportRef={scrollRef}
          className="relative min-h-0 flex-1"
          viewportProps={{ className: 'px-2 pb-2' }}
        >
          <ThreadList
            onRenameThread={onRenameThread}
            onArchiveThread={onArchiveThread}
            onDeleteThread={onDeleteThread}
          />
          <ThreadList
            variant="done"
            onRenameThread={onRenameThread}
            onArchiveThread={onArchiveThread}
            onDeleteThread={onDeleteThread}
          />
        </ScrollArea>
      </CollapsibleContent>
    </Collapsible>
  );
}
