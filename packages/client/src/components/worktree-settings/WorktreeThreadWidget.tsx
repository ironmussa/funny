import type { Thread } from '@funny/shared';
import { threadDisplayTitle } from '@funny/shared/thread-title';
import { MessageSquare } from 'lucide-react';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { openThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { ThreadRowStatusGlyph } from '@/components/thread/ThreadStatusPin';
import { ThreadTitle } from '@/components/thread/ThreadTitle';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { WithTooltip } from '@/components/ui/tooltip';
import { useGridThreadDrag } from '@/hooks/use-grid-thread-drag';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import { useThreadRowStatus } from '@/hooks/use-thread-status-rest';
import { cn } from '@/lib/utils';
import { goToThread } from '@/navigation/go-to-thread';

function useOpenThread(thread: Thread) {
  const navigate = useStableNavigate();
  return useCallback(() => {
    // In the grid view the thread opens in the grid, as from the sidebar.
    if (openThreadInGrid(thread.id)) return;
    goToThread(navigate, thread);
  }, [navigate, thread]);
}

/** The worktree's only thread: a click opens it, and it drags into a grid column. */
function SingleThreadWidget({ thread }: { thread: Thread }) {
  const { t } = useTranslation();
  const open = useOpenThread(thread);
  const { status } = useThreadRowStatus(thread);
  const { dragRef, isDragging } = useGridThreadDrag(thread.id, thread.projectId);
  const title = threadDisplayTitle(thread.title);
  const label = t('worktreeSettings.openThread', { title });
  return (
    <div ref={dragRef} className={cn('flex shrink-0', isDragging && 'opacity-50')}>
      <WithTooltip label={status ? `${title} · ${status.label}` : title}>
        <Button
          variant="outline-muted"
          size="2xs"
          aria-label={status ? `${label} · ${status.label}` : label}
          onClick={open}
          data-testid={`worktree-thread-${thread.id}`}
        >
          <MessageSquare aria-hidden="true" />
          {status && <ThreadRowStatusGlyph thread={thread} status={status} />}
        </Button>
      </WithTooltip>
    </div>
  );
}

function ThreadMenuItem({ thread }: { thread: Thread }) {
  const open = useOpenThread(thread);
  const { status } = useThreadRowStatus(thread);
  return (
    <DropdownMenuItem onClick={open} data-testid={`worktree-thread-${thread.id}`}>
      <MessageSquare aria-hidden="true" />
      <span className="max-w-72 min-w-0">
        <ThreadTitle thread={thread} variant="inline" />
      </span>
      {status && (
        <>
          <ThreadRowStatusGlyph thread={thread} status={status} />
          <span className="sr-only">{status.label}</span>
        </>
      )}
    </DropdownMenuItem>
  );
}

/**
 * Says that a worktree has a thread, without its title in the row: a thread icon
 * with the thread's status, whose tooltip names it and whose click opens it.
 * Several threads show their count and open a menu to pick one. A worktree no
 * thread works in shows nothing.
 */
export function WorktreeThreadWidget({
  threads,
  rowKey,
}: {
  threads: Thread[];
  /** The worktree's name, for the test id of the several-threads button. */
  rowKey: string;
}) {
  const { t } = useTranslation();
  if (threads.length === 0) return null;
  if (threads.length === 1) return <SingleThreadWidget thread={threads[0]} />;
  const label = t('worktreeSettings.threadCount', { count: threads.length });
  return (
    <DropdownMenu>
      <WithTooltip label={label}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline-muted"
            size="2xs"
            className="shrink-0"
            aria-label={label}
            data-testid={`worktree-threads-${rowKey}`}
          >
            <MessageSquare aria-hidden="true" />
            {threads.length}
          </Button>
        </DropdownMenuTrigger>
      </WithTooltip>
      <DropdownMenuContent align="start">
        {threads.map((thread) => (
          <ThreadMenuItem key={thread.id} thread={thread} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
