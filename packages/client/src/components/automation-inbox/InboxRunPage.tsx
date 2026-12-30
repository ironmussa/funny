import type { InboxItem } from '@funny/shared';
import { Check, LoaderCircle, X } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { RunRecoveryCard } from '@/components/automation-recovery/RunRecoveryCard';
import { useOpenRun } from '@/components/automation-recovery/use-run-recovery';
import { CORNER_CLEARANCE, cornerClearance } from '@/components/pane-corners/corner-clearance';
import { AutomationOutcomeCard } from '@/components/thread/AutomationFailedCard';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { EmptyState } from '@/components/ui/empty-state';
import { useAutomationRunItem } from '@/data/automations/hooks';
import { useProjectById } from '@/data/projects/hooks';
import { cn } from '@/lib/utils';

import { runStateLabel } from './RunStateDot';
import { useRunShownState } from './use-run-state';

/**
 * A run that started no agent, in the place of its thread beside the inbox
 * (`/inbox?run=<id>`) and with a thread's look: it has no conversation, only
 * how it ended and how to solve a failure. The row in the inbox opens it, and so
 * does running a failed run again while the new run's check works: once that
 * one has an agent, its thread takes this page's place.
 */
export function InboxRunPage({ runId }: { runId: string }) {
  const { t } = useTranslation();
  const { item, loading } = useAutomationRunItem(runId);
  const open = useOpenRun();
  const thread = item?.run.status === 'running' ? item.thread : undefined;
  const threadId = thread?.id;
  const projectId = thread?.projectId;
  useEffect(() => {
    if (threadId && projectId) open({ runId, threadId }, projectId, true);
  }, [runId, threadId, projectId, open]);
  if (loading) return null;
  if (!item) {
    return (
      <EmptyState
        testId="inbox-run-missing"
        title={t('automationInbox.runMissing', 'This run is not in the inbox')}
      />
    );
  }
  return <RunPage item={item} />;
}

function RunPage({ item }: { item: InboxItem }) {
  const { t } = useTranslation();
  const { run, automation, thread } = item;
  const project = useProjectById(automation.projectId)?.name;
  const state = useRunShownState(run, thread);
  const failed = state === 'failed';
  const ended = failed || state === 'completed' || state === 'archived';

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-testid={`inbox-run-page-${run.id}`}>
      <div
        ref={cornerClearance}
        className={cn(
          'border-border flex h-10 shrink-0 items-center border-b px-3',
          CORNER_CLEARANCE,
        )}
      >
        <Breadcrumb className="min-w-0">
          <BreadcrumbList>
            {project && (
              <>
                <BreadcrumbItem className="shrink-0 whitespace-nowrap">{project}</BreadcrumbItem>
                <BreadcrumbSeparator className="shrink-0">/</BreadcrumbSeparator>
              </>
            )}
            <BreadcrumbItem className="min-w-0">
              <span className="text-foreground truncate text-sm font-medium">
                {automation.name}
              </span>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* The width and spacing of a conversation (`MessageStreamShell`). */}
        <div className="mx-auto w-full max-w-3xl min-w-0 space-y-4 p-4">
          <AutomationOutcomeCard
            icon={failed ? X : ended ? Check : LoaderCircle}
            tone={failed ? 'error' : 'default'}
            title={
              failed
                ? t('thread.automationFailed', 'The automation run failed')
                : runStateLabel(t, state)
            }
            at={run.completedAt ?? run.startedAt}
            message={run.summary}
            testId={`inbox-run-outcome-${run.id}`}
          />
          {failed && <RunRecoveryCard item={item} />}
          {ended && !thread && (
            <p className="text-muted-foreground text-xs">
              {t(
                'automationInbox.noAgent',
                'No agent started in this run, so it has no conversation.',
              )}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
