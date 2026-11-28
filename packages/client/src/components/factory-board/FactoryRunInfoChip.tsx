/**
 * The run's project and how long it has been in its step (or waiting for it),
 * as an info chip on a factory board card's footer line, like the issue and
 * dependency chips beside it (subtle background, tooltip on top). The card
 * shows neither as text, so its footer stays one short line.
 */
import { Folder, Info, Timer } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { GIT_STAT_CHIP_CLASS } from '@/components/git/GitStatChip';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

interface Props {
  projectName: string | undefined;
  /** The time in the current step; absent when the run has none. */
  stepTime: ReactNode;
  testId: string;
}

export function FactoryRunInfoChip({ projectName, stepTime, testId }: Props) {
  const { t } = useTranslation();
  if (!projectName && !stepTime) return null;
  return (
    <Badge variant="subtle" size="stat-group" weight="normal" corners="square">
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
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
          </div>
        </TooltipContent>
      </Tooltip>
    </Badge>
  );
}
