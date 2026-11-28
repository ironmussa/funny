/**
 * What stopped a parked run, as a red error icon first on its board card's
 * footer line. A chip among the gate chips was easy to miss and its few words
 * did not say what went wrong: the icon stands out, and its tooltip says what
 * the problem is, what to do about it, and the reason the run recorded.
 */
import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { GIT_STAT_CHIP_CLASS, GitStatBadge } from '@/components/git/GitStatChip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { FactoryRun } from '@/lib/api/factory';
import { cn } from '@/lib/utils';

import { factoryRunProblem } from './run-gates';

export function FactoryRunProblemIcon({ run }: { run: FactoryRun }) {
  const { t } = useTranslation();
  const problem = factoryRunProblem(t, run);
  if (!problem) return null;
  const testId = `factory-board-problem-${run.id}`;
  return (
    <GitStatBadge>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            role="img"
            aria-label={problem.title}
            className={cn(GIT_STAT_CHIP_CLASS, 'bg-destructive/15 text-destructive')}
            data-testid={testId}
          >
            <CircleAlert className="icon-xs" aria-hidden="true" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-sm">
          <div className="flex flex-col gap-1.5" data-testid={`${testId}-content`}>
            <span
              className="text-destructive flex items-center gap-1 font-medium"
              data-testid={`${testId}-title`}
            >
              <CircleAlert className="icon-xs shrink-0" aria-hidden="true" />
              {problem.title}
            </span>
            {problem.advice && (
              <span data-testid={`${testId}-advice`}>
                <span className="font-medium">
                  {t('factoryBoard.problem.whatToDo', 'What to do:')}
                </span>{' '}
                {problem.advice}
              </span>
            )}
            <span
              className="text-muted-foreground break-words whitespace-pre-line"
              data-testid={`${testId}-detail`}
            >
              {problem.detail}
            </span>
          </div>
        </TooltipContent>
      </Tooltip>
    </GitStatBadge>
  );
}
