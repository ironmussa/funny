import type { Project } from '@funny/shared';
import { NotebookPen } from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { SCRATCH_PICK } from '@/components/live-columns/scratch-pick';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { colorFromName } from '@/components/ui/project-chip';
import { useProjects } from '@/data/projects/hooks';
import { useThreadById } from '@/lib/thread-selectors';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A project id, or {@link SCRATCH_PICK} for a scratch thread. */
  onSelect: (projectId: string) => void;
  /** The projects offered; every project by default. */
  projects?: Project[];
  /** Offers a scratch thread after the projects ({@link SCRATCH_PICK}). On by default. */
  allowScratch?: boolean;
  placeholder?: string;
  title?: string;
  /**
   * The thread whose project is highlighted when the dialog opens (Enter picks
   * it): the grid's selected thread. A scratch thread has no project.
   */
  preselectedThreadId?: string | null;
}

/** An item's cmdk value: what the search matches. cmdk trims item values. */
function projectItemValue(p: { name: string; path?: string | null }): string {
  return `${p.name} ${p.path ?? ''}`.trim();
}

/**
 * Modal project picker for a new thread. Shared by the grid (its header "+"
 * button, the per-cell "New thread" button and the Alt+Shift+N shortcut) and the
 * kanban board's new-thread buttons, so the user always sees the same dialog.
 */
export function ProjectPickerDialog({
  open,
  onOpenChange,
  onSelect,
  projects: offeredProjects,
  allowScratch = true,
  placeholder,
  title,
  preselectedThreadId,
}: Props) {
  const { t } = useTranslation();
  const allProjects = useProjects();
  const projects = offeredProjects ?? allProjects;
  const preselectedProjectId = useThreadById(preselectedThreadId)?.projectId;
  const preselected = preselectedProjectId
    ? projects.find((p) => p.id === preselectedProjectId)
    : undefined;

  // After a pick the focus belongs to what the pick opens (a composer), not to
  // the field the user came from: that is another thread's prompt in the grid.
  const pickedRef = useRef(false);
  const keepFocusAfterPick = (event: Event) => {
    if (pickedRef.current) event.preventDefault();
    pickedRef.current = false;
  };

  const commit = (projectId: string) => {
    pickedRef.current = true;
    onSelect(projectId);
    onOpenChange(false);
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={keepFocusAfterPick}
      // The dialog's content unmounts when it closes, so this applies on every open.
      defaultValue={preselected ? projectItemValue(preselected) : undefined}
    >
      <CommandInput
        data-testid="grid-project-picker-search"
        placeholder={placeholder ?? t('kanban.searchProject', 'Search project...')}
      />
      <CommandList>
        <CommandEmpty>{t('live.noProjects', 'No projects')}</CommandEmpty>
        <CommandGroup heading={title ?? t('live.pickProjectTitle', 'Select a project')}>
          {projects.map((p) => (
            <CommandItem
              key={p.id}
              data-testid={`grid-project-pick-${p.id}`}
              value={projectItemValue(p)}
              onSelect={() => commit(p.id)}
            >
              <span
                className="size-2.5 shrink-0 rounded-full bg-[color:var(--project-dot-color)]"
                style={{ '--project-dot-color': p.color || colorFromName(p.name) }}
              />
              <span className="truncate">{p.name}</span>
            </CommandItem>
          ))}
          {/* Last: a scratch thread, which belongs to no project. */}
          {allowScratch && (
            <CommandItem
              data-testid="grid-project-pick-scratch"
              value={t('sidebar.scratchTitle', 'Quick Chats')}
              onSelect={() => commit(SCRATCH_PICK)}
            >
              <NotebookPen className="icon-sm text-muted-foreground shrink-0" />
              <span className="truncate">{t('sidebar.scratchTitle', 'Quick Chats')}</span>
            </CommandItem>
          )}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
