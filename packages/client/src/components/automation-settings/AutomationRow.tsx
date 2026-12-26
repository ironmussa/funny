import type { Automation, AutomationRun } from '@funny/shared';
import { useTranslation } from 'react-i18next';

import { RunStateDot, runStateLabel } from '@/components/automation-inbox/RunStateDot';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { WithTooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

import { getScheduleLabel } from './automation-form';
import { AutomationRowActions } from './AutomationRowActions';
import { RunDecisions } from './RunDecisions';

interface AutomationRunHistoryProps {
  runs: AutomationRun[];
  onOpenThread: (threadId: string) => void;
  onClose: () => void;
}

function ViewRunButton({
  threadId,
  onOpenThread,
}: {
  threadId: string;
  onOpenThread: (threadId: string) => void;
}) {
  return (
    <Button
      variant="ghost"
      size="2xs"
      data-testid={`automation-run-view-${threadId}`}
      onClick={() => onOpenThread(threadId)}
    >
      View
    </Button>
  );
}

function AutomationRunHistory({ runs, onOpenThread, onClose }: AutomationRunHistoryProps) {
  const { t } = useTranslation();
  return (
    <div className="ml-4 space-y-1">
      {runs.length === 0 ? (
        <p className="text-muted-foreground py-2 pl-2 text-xs">No runs yet.</p>
      ) : (
        runs.slice(0, 10).map((run) => (
          <div
            key={run.id}
            className="border-border/30 space-y-1 rounded border px-2 py-1.5 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <RunStateDot state={run.status} className="size-1.5" />
                <span className="text-muted-foreground truncate">
                  {new Date(run.startedAt).toLocaleString()}
                </span>
                <span className="text-muted-foreground/70">{runStateLabel(t, run.status)}</span>
                {/* No agent ran: what the check said is all there is to see. */}
                {!run.threadId && run.summary && (
                  <WithTooltip label={run.summary}>
                    <span
                      className="text-muted-foreground/70 truncate"
                      data-testid={`automation-run-summary-${run.id}`}
                    >
                      {run.summary}
                    </span>
                  </WithTooltip>
                )}
              </div>
              {run.threadId && (
                <ViewRunButton threadId={run.threadId} onOpenThread={onOpenThread} />
              )}
            </div>
            <RunDecisions run={run} />
          </div>
        ))
      )}
      <Button variant="ghost" size="xs" className="w-full" onClick={onClose}>
        Close
      </Button>
    </div>
  );
}

function AutomationSummary({ a }: { a: Automation }) {
  const { t } = useTranslation();
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2">
        <span
          className={cn(
            'h-2 w-2 rounded-full shrink-0',
            a.enabled ? 'bg-status-success/80' : 'bg-muted-foreground/30',
          )}
        />
        <span className="truncate text-sm font-medium">{a.name}</span>
        <Badge size="xs" variant="subtle">
          {getScheduleLabel(a.schedule)}
        </Badge>
        <Badge size="xs" variant="subtle">
          {a.model}
          {a.effort ? ` · ${a.effort}` : ''}
        </Badge>
        {a.check && (
          <WithTooltip label={a.check.command}>
            <Badge size="xs" variant="subtle" data-testid={`automation-check-badge-${a.id}`}>
              {t('automationCheck.title')}
            </Badge>
          </WithTooltip>
        )}
        {a.runsIn === 'sandbox' && (
          <WithTooltip label={t('automationPlace.sandboxHint')}>
            <Badge size="xs" variant="subtle" data-testid={`automation-place-badge-${a.id}`}>
              {t('automationPlace.sandbox')}
            </Badge>
          </WithTooltip>
        )}
        {a.source === 'repo' && (
          <Badge size="xs" variant="info" data-testid={`automation-repo-badge-${a.id}`}>
            {t('repoAutomations.badge')}
          </Badge>
        )}
        {a.pendingPullRequest && (
          <a
            href={a.pendingPullRequest}
            target="_blank"
            rel="noreferrer"
            className="text-link text-xs hover:underline"
            data-testid={`automation-pull-request-${a.id}`}
          >
            {t('repoAutomations.save.pending')}
          </a>
        )}
        {a.source === 'config' && (
          <Badge size="xs" variant="info" data-testid={`automation-config-badge-${a.id}`}>
            .funny.json
          </Badge>
        )}
      </div>
      <p className="text-muted-foreground mt-0.5 truncate pl-4 text-xs">{a.prompt}</p>
      {a.lastRunAt && (
        <p className="text-muted-foreground/70 mt-0.5 pl-4 text-xs">
          Last run: {new Date(a.lastRunAt).toLocaleString()}
        </p>
      )}
    </div>
  );
}

interface AutomationRowProps {
  a: Automation;
  runsOpen: boolean;
  runs: AutomationRun[];
  onTrigger: (a: Automation) => void;
  onToggleEnabled: (a: Automation) => void;
  onViewRuns: (automationId: string) => void;
  onEdit: (a: Automation) => void;
  onDelete: (a: Automation) => void;
  onOpenThread: (threadId: string) => void;
  onCloseRuns: () => void;
  /** The run-now request is waiting for the server's answer. */
  triggering?: boolean;
}

export function AutomationRow({
  a,
  runsOpen,
  runs,
  onTrigger,
  onToggleEnabled,
  onViewRuns,
  onEdit,
  onDelete,
  onOpenThread,
  onCloseRuns,
  triggering = false,
}: AutomationRowProps) {
  return (
    <div className="space-y-1">
      <div className="settings-item-card group flex items-center justify-between gap-3">
        <AutomationSummary a={a} />

        <AutomationRowActions
          a={a}
          triggering={triggering}
          onTrigger={onTrigger}
          onToggleEnabled={onToggleEnabled}
          onViewRuns={onViewRuns}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      </div>

      {/* Inline run history */}
      {runsOpen && (
        <AutomationRunHistory runs={runs} onOpenThread={onOpenThread} onClose={onCloseRuns} />
      )}
    </div>
  );
}
