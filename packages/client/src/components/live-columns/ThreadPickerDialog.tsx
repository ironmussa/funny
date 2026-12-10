import { useTranslation } from 'react-i18next';

import { ThreadTitle } from '@/components/thread/ThreadAttachmentsBadge';
import { ThreadStatusPin } from '@/components/thread/ThreadStatusPin';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { useLoadedThreadsIn } from '@/data/threads/hooks';
import { useProjectScope } from '@/hooks/use-project-scope';
import { useThreadsForProject } from '@/lib/thread-selectors';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Project whose threads are offered. Without one, the loaded threads of the
   * picked projects (the project scope; every project when none is picked).
   */
  projectId?: string;
  /** Called with the chosen thread id. */
  onSelect: (threadId: string) => void;
  /** Thread ids already placed in the grid — rendered with an "in grid" hint. */
  gridThreadIds?: Set<string>;
}

/**
 * Modal thread picker for an empty grid cell. Lists the threads of one
 * project (or of the project scope) so the user can load an existing thread into the cell instead of
 * creating a new one. Mirrors {@link ProjectPickerDialog}'s CommandDialog shape.
 */
export function ThreadPickerDialog({
  open,
  onOpenChange,
  projectId,
  onSelect,
  gridThreadIds,
}: Props) {
  const { t } = useTranslation();

  const commit = (threadId: string) => {
    onSelect(threadId);
    onOpenChange(false);
  };

  // The list lives inside the dialog content, which is only mounted while the
  // dialog is open: every empty grid cell renders a closed picker, and each
  // one subscribed to the thread lists of every project on load.
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput
        data-testid="grid-thread-picker-search"
        placeholder={t('live.searchThread', 'Search thread...')}
      />
      <ThreadPickerList projectId={projectId} gridThreadIds={gridThreadIds} onPick={commit} />
    </CommandDialog>
  );
}

function ThreadPickerList({
  projectId,
  gridThreadIds,
  onPick,
}: Pick<Props, 'projectId' | 'gridThreadIds'> & { onPick: (threadId: string) => void }) {
  const { t } = useTranslation();
  const { projectIds } = useProjectScope();
  const projectThreads = useThreadsForProject(projectId ?? '');
  const scopedThreads = useLoadedThreadsIn(projectIds);
  const threads = projectId ? projectThreads : scopedThreads;

  return (
    <CommandList>
      <CommandEmpty>{t('live.noThreads', 'No threads')}</CommandEmpty>
      <CommandGroup heading={t('live.pickThreadTitle', 'Load an existing thread')}>
        {threads.map((thread) => {
          const inGrid = gridThreadIds?.has(thread.id);
          return (
            <CommandItem
              key={thread.id}
              data-testid={`grid-thread-pick-${thread.id}`}
              value={`${thread.title} ${thread.id}`}
              onSelect={() => onPick(thread.id)}
            >
              {/* `status-glyph-dots`: like a sidebar thread row, a dot theme (Minimal) shows dots here. */}
              <span className="status-glyph-dots inline-flex shrink-0">
                <ThreadStatusPin thread={thread} hoverGroup="row" showStatusTooltip />
              </span>
              {thread.title ? (
                <ThreadTitle
                  as="span"
                  title={thread.title}
                  className="text-sm"
                  containerClassName="min-w-0 flex-1"
                />
              ) : (
                <span className="truncate">{t('common.untitled', 'Untitled')}</span>
              )}
              {inGrid && (
                <span className="text-muted-foreground text-2xs ml-auto shrink-0">
                  {t('live.inGrid', 'in grid')}
                </span>
              )}
            </CommandItem>
          );
        })}
      </CommandGroup>
    </CommandList>
  );
}
