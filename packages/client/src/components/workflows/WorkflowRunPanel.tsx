import type { WorkflowRunDetail, WorkflowRunStep } from '@funny/shared/contracts/workflow-runs';
import type { DomainError } from '@funny/shared/errors';
import { threadDisplayTitle } from '@funny/shared/thread-title';
import { RotateCw, Square, X } from 'lucide-react';
import type { ResultAsync } from 'neverthrow';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { toast } from '@/components/ui/toast';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { cancelWorkflowRun, resumeWorkflowRun } from '@/data/workflow-runs/actions';
import { useTimeAgo } from '@/hooks/use-time-ago';
import { formatActionDuration } from '@/lib/github-actions';
import { cn } from '@/lib/utils';
import { buildThreadPath } from '@/navigation/thread-paths';

import { NODE_STATUS_LOOK } from './node-status';
import { WorkflowApprovalCard } from './WorkflowApprovalCard';
import { WorkflowRunState } from './WorkflowRunState';

interface WorkflowRunPanelProps {
  /** Undefined while loading and when `failed`. */
  run: WorkflowRunDetail | undefined;
  failed: boolean;
  onClose: () => void;
}

/** One run: what it asks, its steps with their agents and answers, cancel and resume. */
export function WorkflowRunPanel({ run, failed, onClose }: WorkflowRunPanelProps) {
  const { t } = useTranslation();
  return (
    <section
      className="border-border flex flex-col gap-3 rounded-md border p-3"
      data-testid="workflow-run-panel"
    >
      <div className="flex items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium">
          {run?.workflowName ?? t('workflows.runs')}
        </h3>
        {run ? <WorkflowRunState run={run} /> : null}
        <TooltipIconButton
          size="icon-xs"
          tooltip={t('workflows.closeRun')}
          onClick={onClose}
          data-testid="workflow-run-close"
        >
          <X />
        </TooltipIconButton>
      </div>
      {run ? <RunBody run={run} /> : null}
      {!run && failed ? <EmptyState fill={false} title={t('workflows.runNotFound')} /> : null}
      {!run && !failed ? <LoadingState /> : null}
    </section>
  );
}

function RunBody({ run }: { run: WorkflowRunDetail }) {
  const { t } = useTranslation();
  const started = useTimeAgo(run.createdAt);
  return (
    <>
      <div className="text-muted-foreground flex items-center gap-2 text-xs">
        <Link
          to={buildThreadPath({ id: run.threadId })}
          className="hover:text-foreground min-w-0 flex-1 truncate underline"
          data-testid="workflow-run-thread"
        >
          {threadDisplayTitle(run.threadTitle, run.threadId)}
        </Link>
        <span className="shrink-0">
          {started}
          {run.endedAt === null ? null : ` · ${formatActionDuration(run.endedAt - run.createdAt)}`}
        </span>
      </div>
      {run.error ? (
        <p
          className="text-destructive text-xs break-words whitespace-pre-wrap"
          data-testid="workflow-run-error"
        >
          {run.error}
        </p>
      ) : null}
      <RunActions run={run} />
      {run.approvals.map((approval) => (
        <WorkflowApprovalCard key={approval.id} approval={approval} />
      ))}
      <ol className="flex flex-col gap-2" aria-label={t('workflows.steps')}>
        {run.steps.map((step) => (
          <RunStep key={step.id} step={step} />
        ))}
      </ol>
    </>
  );
}

function RunActions({ run }: { run: WorkflowRunDetail }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const act = (action: ResultAsync<{ ok: true }, DomainError>) => {
    setBusy(true);
    void action.match(
      () => setBusy(false),
      (error) => {
        setBusy(false);
        toast.error(error.message);
      },
    );
  };

  if (run.status === 'failed') {
    return (
      <Button
        className="self-start"
        disabled={busy}
        onClick={() => act(resumeWorkflowRun(run.id))}
        data-testid="workflow-run-resume"
      >
        <RotateCw className="icon-sm" />
        {t('workflows.resumeRun')}
      </Button>
    );
  }
  if (run.status !== 'running') return null;
  return (
    <>
      <Button
        className="self-start"
        variant="outline"
        disabled={busy}
        onClick={() => setConfirming(true)}
        data-testid="workflow-run-cancel"
      >
        <Square className="icon-sm" />
        {t('workflows.cancelRun')}
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('workflows.cancelRun')}
        description={t('workflows.cancelRunHelp')}
        cancelLabel={t('workflows.keepRun')}
        confirmLabel={t('workflows.cancelRun')}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          act(cancelWorkflowRun(run.id));
        }}
      />
    </>
  );
}

const INDENT = ['', 'pl-4', 'pl-8', 'pl-12'];

function RunStep({ step }: { step: WorkflowRunStep }) {
  const { t } = useTranslation();
  const { icon: Icon, text } = NODE_STATUS_LOOK[step.status];
  const state = t(`workflows.nodeState.${step.status}`);
  return (
    <li
      className={cn('flex flex-col gap-1 text-xs', INDENT[Math.min(step.depth, INDENT.length - 1)])}
      data-testid={`workflow-run-step-${step.id}`}
      data-status={step.status}
    >
      <div className="flex items-center gap-2">
        <span className={cn('shrink-0', text)}>
          <Icon className="icon-sm" aria-label={state} />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm">{step.name}</span>
        <span className="text-muted-foreground shrink-0">
          {[
            step.visits > 1 ? t('workflows.visits', { count: step.visits }) : null,
            step.startedAt !== null && step.finishedAt !== null
              ? formatActionDuration(step.finishedAt - step.startedAt)
              : state,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      {step.threadIds.map((threadId, index) => (
        <Link
          key={threadId}
          to={buildThreadPath({ id: threadId })}
          className="text-muted-foreground hover:text-foreground truncate underline"
          data-testid={`workflow-run-step-thread-${threadId}`}
        >
          {step.threadIds.length === 1
            ? t('workflows.stepThread')
            : t('workflows.stepThreadN', { n: index + 1 })}
        </Link>
      ))}
      {step.error ? (
        <p className="text-destructive break-words whitespace-pre-wrap">{step.error}</p>
      ) : null}
      {step.output ? (
        <details>
          <summary
            className="text-muted-foreground hover:text-foreground cursor-pointer"
            data-testid={`workflow-run-step-output-${step.id}`}
          >
            {t('workflows.output')}
          </summary>
          <pre className="bg-muted mt-1 max-h-60 overflow-auto rounded p-2 font-mono text-xs whitespace-pre-wrap">
            {step.output}
          </pre>
        </details>
      ) : null}
    </li>
  );
}
