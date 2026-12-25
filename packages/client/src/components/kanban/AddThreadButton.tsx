import type { Project } from '@funny/shared';
import { SquarePen } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { colorFromName } from '@/components/ui/project-chip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

const COLUMN_BUTTON_CLASS =
  'text-muted-foreground hover:bg-accent hover:text-foreground ml-auto rounded p-0.5 transition-colors';

interface Props {
  projectId?: string;
  projects: Project[];
  onSelect: (projectId: string) => void;
  /** The button's test id (the column's by default). */
  testId?: string;
  /** Replaces the column's button style (a view header uses its own icon size). */
  className?: string;
}

/**
 * "+" button at the top of a kanban column (and in the board's header). In single-project mode it goes
 * straight to a new thread; otherwise it opens a Popover with a project
 * search list so the user picks the target project first.
 */
export function AddThreadButton({
  projectId,
  projects,
  onSelect,
  testId = 'kanban-add-thread',
  className,
}: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  if (projectId) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            data-testid={testId}
            className={className ?? COLUMN_BUTTON_CLASS}
            onClick={() => onSelect(projectId)}
            aria-label={t('kanban.addThread')}
          >
            <SquarePen className="icon-base" />
          </button>
        </TooltipTrigger>
        <TooltipContent>{t('kanban.addThread')}</TooltipContent>
      </Tooltip>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              data-testid={testId}
              className={className ?? COLUMN_BUTTON_CLASS}
              aria-label={t('kanban.addThread')}
            >
              <SquarePen className="icon-base" />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{t('kanban.addThread')}</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" padding="none" className="w-64">
        <Command>
          <CommandInput
            placeholder={t('kanban.searchProject')}
            data-testid="kanban-add-thread-search-input"
          />
          <CommandList>
            <CommandEmpty>{t('commandPalette.noResults')}</CommandEmpty>
            <CommandGroup>
              {projects.map((project) => (
                <CommandItem
                  key={project.id}
                  value={`${project.name} ${project.path}`}
                  onSelect={() => {
                    setOpen(false);
                    onSelect(project.id);
                  }}
                  data-testid={`kanban-add-thread-project-${project.id}`}
                >
                  <span
                    className="size-2.5 shrink-0 rounded-full bg-[color:var(--project-dot-color)]"
                    style={{ '--project-dot-color': project.color || colorFromName(project.name) }}
                  />
                  <span className="truncate">{project.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
