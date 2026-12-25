import type { Project } from '@funny/shared';
import { ChevronDown } from 'lucide-react';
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
import { cn } from '@/lib/utils';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: Project[];
  projectFilter: string | null;
  filteredProjectName?: string;
  onChange: (projectId: string | null) => void;
  /** `data-testid` of the chip; the options derive theirs from it. */
  testId?: string;
}

/** The "filter by project" chip and its searchable list (All threads, Analytics). */
export function ProjectFilterPopover({
  open,
  onOpenChange,
  projects,
  projectFilter,
  filteredProjectName,
  onChange,
  testId = 'all-threads-project-filter',
}: Props) {
  const { t } = useTranslation();

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid={testId}
          className={cn(
            'inline-flex items-center gap-1 px-2 py-1 text-xs rounded-md border transition-colors whitespace-nowrap',
            projectFilter
              ? 'bg-accent text-accent-foreground border-accent-foreground/20'
              : 'bg-transparent text-muted-foreground border-border hover:bg-accent/50 hover:text-foreground',
          )}
        >
          {projectFilter && filteredProjectName
            ? filteredProjectName
            : t('allThreads.filterProject')}
          <ChevronDown className="icon-xs opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" padding="none" className="w-[240px]">
        <Command>
          <CommandInput placeholder={t('kanban.searchProject')} data-testid={`${testId}-search`} />
          <CommandList>
            <CommandEmpty>{t('commandPalette.noResults')}</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value={t('allThreads.allProjects')}
                onSelect={() => {
                  onChange(null);
                  onOpenChange(false);
                }}
                checked={!projectFilter}
                data-testid={`${testId}-all`}
              >
                <span className="flex-1">{t('allThreads.allProjects')}</span>
              </CommandItem>
              {projects.map((p) => (
                <CommandItem
                  key={p.id}
                  value={`${p.name} ${p.path ?? ''}`}
                  onSelect={() => {
                    onChange(p.id);
                    onOpenChange(false);
                  }}
                  checked={projectFilter === p.id}
                  data-testid={`${testId}-option-${p.id}`}
                >
                  <span className="flex-1 truncate">{p.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
