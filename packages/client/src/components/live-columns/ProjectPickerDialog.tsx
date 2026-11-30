import { NotebookPen } from 'lucide-react';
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

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A project id, or {@link SCRATCH_PICK} for a scratch thread. */
  onSelect: (projectId: string) => void;
  placeholder?: string;
  title?: string;
}

/**
 * Modal project picker for the grid (Live) view. Shared by the header "+"
 * button, the per-cell "New thread" button, and the Ctrl+N shortcut so the
 * user always sees the same dialog.
 */
export function ProjectPickerDialog({ open, onOpenChange, onSelect, placeholder, title }: Props) {
  const { t } = useTranslation();
  const projects = useProjects();

  const commit = (projectId: string) => {
    onSelect(projectId);
    onOpenChange(false);
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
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
              value={`${p.name} ${p.path ?? ''}`}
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
          <CommandItem
            data-testid="grid-project-pick-scratch"
            value={t('sidebar.scratchTitle', 'Quick Chats')}
            onSelect={() => commit(SCRATCH_PICK)}
          >
            <NotebookPen className="icon-sm text-muted-foreground shrink-0" />
            <span className="truncate">{t('sidebar.scratchTitle', 'Quick Chats')}</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
