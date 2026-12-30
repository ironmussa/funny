/**
 * The run's project, how long it has been in its step (or waiting for it) and
 * its thread's uncommitted changes, as an info chip on a factory board card's footer line, like the issue and
 * dependency chips beside it (subtle background, tooltip on top). The card
 * shows neither as text, so its footer stays one short line.
 */
import { Folder, Info, Timer } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { DiffStats } from '@/components/DiffStats';
import { GIT_STAT_CHIP_CLASS, GitStatBadge } from '@/components/git/GitStatChip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

interface Props {
  projectName: string | undefined;
  /** The time in the current step; absent when the run has none. */
  stepTime: ReactNode;
  /** The card thread's uncommitted changes; absent or empty when there are none. */
  diff?: { linesAdded: number; linesDeleted: number; dirtyFileCount: number };
  testId: string;
}

export function FactoryRunInfoChip({ projectName, stepTime, diff, testId }: Props) {
  const { t } = useTranslation();
  const dirty = diff && diff.dirtyFileCount > 0 ? diff : null;
  if (!projectName && !stepTime && !dirty) return null;
  return (
    <GitStatBadge>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            data-chip-main=""
            role="img"
            aria-label={t('factoryBoard.info', 'Run details')}
            className={cn(GIT_STAT_CHIP_CLASS, 'text-muted-foreground')}
            data-testid={testId}
          >
            <Info className="icon-xs" aria-hidden="true" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">
          <div className="flex flex-col gap-1" data-testid={`${testId}-content`}>
            {projectName && (
              <span className="flex items-center gap-1" data-testid={`${testId}-project`}>
                <Folder className="icon-xs shrink-0" aria-hidden="true" />
                {projectName}
              </span>
            )}
            {stepTime && (
              <span className="flex items-center gap-1" data-testid={`${testId}-step`}>
                <Timer className="icon-xs shrink-0" aria-hidden="true" />
                {stepTime}
              </span>
            )}
            {dirty && (
              <span className="flex items-center gap-1" data-testid={`${testId}-diff`}>
                <DiffStats
                  bare
                  linesAdded={dirty.linesAdded}
                  linesDeleted={dirty.linesDeleted}
                  dirtyFileCount={dirty.dirtyFileCount}
                />
              </span>
            )}
          </div>
        </TooltipContent>
      </Tooltip>
    </GitStatBadge>
  );
}
