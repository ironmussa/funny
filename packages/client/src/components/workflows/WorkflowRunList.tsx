import type { WorkflowRunSummary } from '@funny/shared/contracts/workflow-runs';
import { threadDisplayTitle } from '@funny/shared/thread-title';
import { useTranslation } from 'react-i18next';

import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { useWorkflowRuns } from '@/data/workflow-runs/hooks';
import { useTimeAgo } from '@/hooks/use-time-ago';
import { formatActionDuration } from '@/lib/github-actions';
import { cn } from '@/lib/utils';

import { WorkflowRunState } from './WorkflowRunState';

interface WorkflowRunListProps {
  projectId: string;
  shownRunId: string | null;
  onOpen: (runId: string) => void;
}

/** The user's runs in the project: those that wait for them, then the newest. */
export function WorkflowRunList({ projectId, shownRunId, onOpen }: WorkflowRunListProps) {
  const { t } = useTranslation();
  const runs = useWorkflowRuns(projectId);
  return (
    <section className="border-border flex min-h-0 flex-1 flex-col border-t">
      <h2 className="text-muted-foreground px-3 py-2 text-xs font-medium uppercase">
        {t('workflows.runs')}
      </h2>
      <div className="min-h-0 flex-1 overflow-auto p-1" data-testid="workflow-run-list">
        {runs === undefined ? <LoadingState /> : null}
        {runs?.length === 0 ? <EmptyState fill={false} title={t('workflows.noRuns')} /> : null}
        {runs?.map((run) => (
          <RunRow key={run.id} run={run} shown={run.id === shownRunId} onOpen={onOpen} />
        ))}
      </div>
    </section>
  );
}

function RunRow({
  run,
  shown,
  onOpen,
}: {
  run: WorkflowRunSummary;
  shown: boolean;
  onOpen: (runId: string) => void;
}) {
  const started = useTimeAgo(run.createdAt);
  return (
    <button
      type="button"
      onClick={() => onOpen(run.id)}
      aria-current={shown ? 'true' : undefined}
      data-testid={`workflow-run-${run.id}`}
      className={cn(
        'hover:bg-accent flex w-full flex-col gap-1 rounded px-2 py-2 text-left text-sm',
        shown && 'bg-accent text-accent-foreground',
      )}
    >
      <span className="flex w-full items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{run.workflowName}</span>
        <WorkflowRunState run={run} />
      </span>
      <span className="text-muted-foreground flex w-full gap-2 text-xs">
        <span className="min-w-0 flex-1 truncate">
          {threadDisplayTitle(run.threadTitle, run.threadId)}
          {run.status === 'running' && run.currentStep ? ` · ${run.currentStep}` : null}
        </span>
        <span className="shrink-0">
          {started}
          {run.endedAt === null ? null : ` · ${formatActionDuration(run.endedAt - run.createdAt)}`}
        </span>
      </span>
    </button>
  );
}
