import type { Automation, AutomationRun } from '@funny/shared';
import { FolderGit2 } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { RunStateDot, runStateLabel } from '@/components/automation-inbox/RunStateDot';
import { useRunShownState } from '@/components/automation-inbox/use-run-state';
import { highlightSetting } from '@/components/settings/use-settings-filter';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { WithTooltip } from '@/components/ui/tooltip';
import { timeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/ui-store';

import { AutomationRowActions } from './AutomationRowActions';
import { RunDecisions } from './RunDecisions';
import { scheduleLabel } from './schedule-label';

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

/** When a run started and its state. */
function RunStarted({ run }: { run: AutomationRun }) {
  const { t } = useTranslation();
  const state = useRunShownState(run);
  return (
    <>
      <RunStateDot state={state} className="size-1.5" />
      <span className="text-muted-foreground truncate">
        {new Date(run.startedAt).toLocaleString()}
      </span>
      <span className="text-muted-foreground/70">{runStateLabel(t, state)}</span>
    </>
  );
}

export function AutomationRunHistory({ runs, onOpenThread, onClose }: AutomationRunHistoryProps) {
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
                <RunStarted run={run} />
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

/** A prompt can fill the screen: its tooltip has the start of it. */
const DETAIL_TOOLTIP_CHARS = 300;

/** The line of the automation the settings opened on scrolls into view, marked. */
function useAskedLine(automationId: string | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const asked = useUIStore(
    (s) =>
      automationId !== undefined && s.settingsOpen && s.settingsAutomation?.id === automationId,
  );
  useEffect(() => {
    if (asked && ref.current) highlightSetting(ref.current);
  }, [asked]);
  return ref;
}

/**
 * An automation on one line: its name, a muted text that takes the room left (the
 * prompt, the file), then its badges, its last run and its actions.
 */
export function AutomationLine({
  automationId,
  dot,
  name,
  detail,
  mono = false,
  badges,
  lastRunAt,
  actions,
  testId,
}: {
  /** The caller's automation: absent for one the repository defines and another member has on. */
  automationId?: string;
  dot?: ReactNode;
  name: string;
  detail: string;
  /** The detail is a path. */
  mono?: boolean;
  badges: ReactNode;
  lastRunAt?: string;
  actions: ReactNode;
  testId?: string;
}) {
  const { t } = useTranslation();
  const ref = useAskedLine(automationId);
  return (
    // A container: the settings page is narrower than the popup, and leaves out `AgentBadges`.
    <div
      ref={ref}
      className="settings-item-card group @container flex h-10 items-center"
      data-testid={testId}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {dot}
        <span className="min-w-16 truncate text-sm font-medium">{name}</span>
        <WithTooltip
          label={
            detail.length > DETAIL_TOOLTIP_CHARS
              ? `${detail.slice(0, DETAIL_TOOLTIP_CHARS)}…`
              : detail
          }
        >
          <span
            className={cn(
              'text-muted-foreground min-w-0 flex-1 truncate text-xs',
              mono && 'font-mono',
            )}
          >
            {detail}
          </span>
        </WithTooltip>
        <div className="flex shrink-0 items-center gap-1">{badges}</div>
        {lastRunAt && (
          <WithTooltip label={`Last run: ${new Date(lastRunAt).toLocaleString()}`}>
            <span className="text-muted-foreground/70 shrink-0 text-xs tabular-nums">
              {timeAgo(lastRunAt, t)}
            </span>
          </WithTooltip>
        )}
        {actions}
      </div>
    </div>
  );
}

/**
 * When the agent starts, its model, and whether funny opens issues with what it
 * finds. Only where the line has room.
 */
export function AgentBadges({ a }: { a: Automation }) {
  const { t } = useTranslation();
  const agent = a.effort ? `${a.model} · ${a.effort}` : a.model;
  return (
    <div className="hidden items-center gap-1 @3xl:flex">
      <WithTooltip label={a.check ? a.check.command : t('automationCheck.alwaysHint')}>
        <Badge
          size="xs"
          variant="subtle"
          data-testid={`automation-${a.check ? 'check' : 'always'}-badge-${a.id}`}
        >
          {t(`automationCheck.${a.check ? 'badge' : 'badgeAlways'}`, { agent })}
        </Badge>
      </WithTooltip>
      {a.issues && (
        <Badge size="xs" variant="subtle" data-testid={`automation-issues-badge-${a.id}`}>
          {t('automationIssues.badge')}
        </Badge>
      )}
    </div>
  );
}

/** Whether it is on. */
export function EnabledDot({ enabled }: { enabled: boolean }) {
  return (
    <span
      className={cn(
        'h-2 w-2 rounded-full shrink-0',
        enabled ? 'bg-status-success/80' : 'bg-muted-foreground/30',
      )}
    />
  );
}

/** When it runs, what it runs and where it is defined. */
function AutomationBadges({ a }: { a: Automation }) {
  const { t, i18n } = useTranslation();
  return (
    <>
      <Badge size="xs" variant="subtle">
        {scheduleLabel(t, i18n.language, a.schedule)}
      </Badge>
      <AgentBadges a={a} />
      {a.runsIn === 'sandbox' && (
        <WithTooltip label={t('automationPlace.sandboxHint')}>
          <Badge size="xs" variant="subtle" data-testid={`automation-place-badge-${a.id}`}>
            {t('automationPlace.sandbox')}
          </Badge>
        </WithTooltip>
      )}
      {!a.enabled && (
        <Badge size="xs" variant="subtle" data-testid={`automation-off-badge-${a.id}`}>
          {t('repoAutomations.off')}
        </Badge>
      )}
      {a.source === 'repo' && (
        <WithTooltip label={t('repoAutomations.badge')}>
          <span
            role="img"
            aria-label={t('repoAutomations.title')}
            className="text-muted-foreground"
            data-testid={`automation-repo-badge-${a.id}`}
          >
            <FolderGit2 className="icon-sm" />
          </span>
        </WithTooltip>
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
    </>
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
      <AutomationLine
        automationId={a.id}
        dot={<EnabledDot enabled={a.enabled} />}
        name={a.name}
        detail={a.prompt}
        badges={<AutomationBadges a={a} />}
        lastRunAt={a.lastRunAt}
        actions={
          <AutomationRowActions
            a={a}
            triggering={triggering}
            onTrigger={onTrigger}
            onToggleEnabled={onToggleEnabled}
            onViewRuns={onViewRuns}
            onEdit={onEdit}
            onDelete={onDelete}
          />
        }
      />

      {/* Inline run history */}
      {runsOpen && (
        <AutomationRunHistory runs={runs} onOpenThread={onOpenThread} onClose={onCloseRuns} />
      )}
    </div>
  );
}
