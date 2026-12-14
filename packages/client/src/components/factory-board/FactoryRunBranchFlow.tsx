/**
 * A run's branch flow on its card (issue #618): `base ← head`, the base being
 * its pull request's when it has one. A problem the server found (the pull
 * request merges elsewhere, the base is gone) turns the chip into a warning
 * whose tooltip says why. The client words what the server sent; it does not
 * decide the flow.
 */
import { TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { BranchBadge } from '@/components/BranchBadge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { FactoryRun } from '@/lib/api/factory';
import { factoryRunBranchProblemText } from '@/lib/factory-run-labels';
import { cn } from '@/lib/utils';

type BranchFlowRun = Pick<
  FactoryRun,
  'id' | 'baseBranch' | 'headBranch' | 'prBase' | 'branchProblem'
>;

/**
 * The base the card shows: where the pull request merges once it has one,
 * else the run's base, else (a queued run held on it) the missing branch.
 */
function shownBase(run: BranchFlowRun): string | null {
  const missing = run.branchProblem?.kind === 'base-missing' ? run.branchProblem.branch : null;
  return run.prBase ?? run.baseBranch ?? missing;
}

export function FactoryRunBranchFlow({ run }: { run: BranchFlowRun }) {
  const { t } = useTranslation();
  const base = shownBase(run);
  // Before admission a run has no base yet: there is no flow to show.
  if (!base) return null;
  const problem = run.branchProblem;
  const danger = problem?.kind === 'base-missing';
  const flow = `${base} ← ${run.headBranch}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className={cn(
            'inline-flex max-w-full min-w-0 items-center gap-0.5 rounded-full',
            problem && 'ring-1',
            problem && (danger ? 'ring-status-error' : 'ring-status-warning'),
          )}
          data-testid={`factory-board-branch-flow-${run.id}`}
          data-problem={problem?.kind}
        >
          {problem && (
            <TriangleAlert
              className={cn(
                'icon-xs ml-1 shrink-0',
                danger ? 'text-status-error' : 'text-status-warning',
              )}
              aria-hidden="true"
            />
          )}
          <BranchBadge
            branch={base}
            size="xs"
            tooltip={false}
            className="max-w-[45%]"
            data-testid={`factory-board-branch-flow-base-${run.id}`}
          />
          <span className="text-muted-foreground chip-text shrink-0" aria-hidden="true">
            ←
          </span>
          <BranchBadge
            branch={run.headBranch}
            size="xs"
            tooltip={false}
            className="min-w-0"
            data-testid={`factory-board-branch-flow-head-${run.id}`}
          />
          <span className="sr-only">
            {problem ? factoryRunBranchProblemText(t, problem) : flow}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-sm">
        <div className="font-mono break-all">{flow}</div>
        {problem && (
          <div
            className="mt-1 whitespace-pre-line"
            data-testid={`factory-board-branch-flow-problem-${run.id}`}
          >
            {factoryRunBranchProblemText(t, problem)}
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
