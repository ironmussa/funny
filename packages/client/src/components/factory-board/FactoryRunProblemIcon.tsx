/**
 * What stopped a parked run, as a red error icon first on its board card's
 * footer line. A chip among the gate chips was easy to miss and its few words
 * did not say what went wrong: the icon stands out, and its tooltip says what
 * the problem is, what to do about it, and the reason the run recorded. The
 * phases board's stopped cards use the same icon for every kind of stop.
 */
import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { GIT_STAT_CHIP_CLASS, GitStatBadge } from '@/components/git/GitStatChip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { FactoryRun } from '@/lib/api/factory';
import { cn } from '@/lib/utils';

import { type FactoryRunProblem, factoryRunProblem, factoryRunStopInfo } from './run-gates';

export function FactoryRunProblemIcon({ run }: { run: FactoryRun }) {
  const { t } = useTranslation();
  const problem = factoryRunProblem(t, run);
  return problem ? <ProblemIcon run={run} problem={problem} tone="danger" /> : null;
}

/** The same icon on a card of the Stopped column: why it stopped, whatever the reason. */
export function FactoryRunStopIcon({ run, tone }: { run: FactoryRun; tone: ProblemTone }) {
  const { t } = useTranslation();
  return <ProblemIcon run={run} problem={factoryRunStopInfo(t, run)} tone={tone} />;
}

type ProblemTone = 'danger' | 'warning';

/** The icon's color alone: a fill would draw a square inside the round chip. */
const TONE_TEXT: Record<ProblemTone, string> = {
  danger: 'text-destructive',
  warning: 'text-status-warning',
};

function ProblemIcon({
  run,
  problem,
  tone,
}: {
  run: FactoryRun;
  problem: FactoryRunProblem;
  tone: ProblemTone;
}) {
  const { t } = useTranslation();
  const testId = `factory-board-problem-${run.id}`;
  return (
    <GitStatBadge>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            data-chip-main=""
            role="img"
            aria-label={problem.title}
            className={cn(GIT_STAT_CHIP_CLASS, TONE_TEXT[tone])}
            data-testid={testId}
          >
            <CircleAlert className="icon-xs" aria-hidden="true" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-sm">
          <div className="flex flex-col gap-1.5" data-testid={`${testId}-content`}>
            <span
              className={cn('flex items-center gap-1 font-medium', TONE_TEXT[tone])}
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
