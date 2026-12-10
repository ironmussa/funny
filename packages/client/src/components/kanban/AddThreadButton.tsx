import type { Project } from '@funny/shared';
import { SquarePen } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ProjectPickerResults } from '@/components/kanban/ProjectPickerResults';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SearchBar } from '@/components/ui/search-bar';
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
  const [search, setSearch] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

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

  const filtered = search
    ? projects.filter((p) => p.name.toLowerCase().includes(search.toLowerCase()))
    : projects;

  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) setSearch('');
      }}
    >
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
        <div className="border-border/50 border-b px-2 py-1.5">
          <SearchBar
            inputRef={inputRef}
            query={search}
            onQueryChange={setSearch}
            placeholder={t('kanban.searchProject')}
            totalMatches={filtered.length}
            resultLabel={search ? `${filtered.length}/${projects.length}` : ''}
            autoFocus
            testIdPrefix="kanban-add-thread-search"
          />
        </div>
        <ScrollArea variant="inset-y" className="max-h-56">
          <ProjectPickerResults
            projects={filtered}
            onSelect={(id) => {
              setOpen(false);
              setSearch('');
              onSelect(id);
            }}
          />
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
