import type { Project } from '@funny/shared';
import { SquarePen } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ProjectPickerDialog } from '@/components/live-columns/ProjectPickerDialog';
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
 * New-thread button at the top of a kanban column (and in the board's header).
 * In single-project mode it goes straight to a new thread; otherwise it opens
 * the grid's project picker so the user picks the target project first. The
 * picker offers no scratch thread: the board shows only threads of a project.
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

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            data-testid={testId}
            className={className ?? COLUMN_BUTTON_CLASS}
            onClick={() => (projectId ? onSelect(projectId) : setOpen(true))}
            aria-label={t('kanban.addThread')}
          >
            <SquarePen className="icon-base" />
          </button>
        </TooltipTrigger>
        <TooltipContent>{t('kanban.addThread')}</TooltipContent>
      </Tooltip>
      {!projectId && (
        <ProjectPickerDialog
          open={open}
          onOpenChange={setOpen}
          onSelect={onSelect}
          projects={projects}
          allowScratch={false}
        />
      )}
    </>
  );
}
