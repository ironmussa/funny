/**
 * WorkflowEventGroup — Collapsible group that wraps all events from a single
 * git workflow run (workflow:started → git events → workflow:completed).
 * Styled consistently with PipelineEventGroup's chevron + badge pattern.
 */

import type { ThreadEvent } from '@funny/shared';
import { GitCommit, Check, X } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/shallow';

import { SubItemsList } from '@/components/GitProgressModal';
import { ToolCardChevron } from '@/components/tool-cards/ToolCardChevron';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { stripAnsi } from '@/lib/ansi-to-html';
import type { GitProgressStep } from '@/lib/git-progress-types';
import { parseThreadEventData } from '@/lib/thread-event-data';
import { timeAgo } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';
import { useCommitProgressStore } from '@/stores/commit-progress-store';

import { EVENT_CARD_TOGGLE, EventCard, EventCardIcon, EventCardTitle } from './EventCard';
import { WorkflowEventCard } from './WorkflowEventCard';

/** Labels for workflow actions */
const ACTION_LABELS = new Map(
  Object.entries({
    commit: 'Commit',
    amend: 'Amend',
    'commit-push': 'Commit & Push',
    'commit-pr': 'Commit & PR',
    'commit-merge': 'Commit & Merge',
    push: 'Push',
    merge: 'Merge',
    'create-pr': 'Create PR',
  }),
);

/** A workflow's state as its events tell it. */
interface WorkflowStatus {
  label: string;
  action: string;
  icon: typeof GitCommit;
  running: boolean;
  /** The color of its card. */
  tone: 'default' | 'error';
  error?: string;
}

/** Derive the workflow status from the events */
function getWorkflowStatus(events: ThreadEvent[]): WorkflowStatus {
  // Find the workflow:started event for the action label
  const startedEvent = events.find((e) => e.type === 'workflow:started');
  const completedEvent = events.find((e) => e.type === 'workflow:completed');
  const startData = startedEvent ? parseThreadEventData(startedEvent.data) : {};
  const action = startData.action || '';
  const actionLabel = ACTION_LABELS.get(action) || action;

  if (completedEvent) {
    const metadata = parseThreadEventData(completedEvent.data);
    if (metadata.status === 'completed') {
      return {
        label: 'completed',
        action: actionLabel,
        icon: Check,
        running: false,
        tone: 'default',
      };
    }
    return {
      label: 'failed',
      action: actionLabel,
      icon: X,
      running: false,
      tone: 'error',
      // SAFETY: the runtime's git-workflow-service writes workflow:completed with
      // `error` set from a string (result.error or String(err)) or left out.
      error: metadata.error as string | undefined,
    };
  }

  return { label: 'running', action: actionLabel, icon: GitCommit, running: true, tone: 'default' };
}

/** Progress of a workflow with no active entry in the store. */
interface EmptyProgress {
  stepLabel: null;
  steps: GitProgressStep[];
}

/** Stable empty result — avoids creating new references on every selector call */
const EMPTY_PROGRESS: EmptyProgress = {
  stepLabel: null,
  steps: [],
};

/** Get active progress data from the commit progress store for a workflow */
function useActiveProgress(
  workflowId: string | undefined,
  isRunning: boolean,
): {
  stepLabel: string | null;
  steps: GitProgressStep[];
} {
  return useCommitProgressStore(
    useShallow((state) => {
      if (!isRunning || !workflowId) return EMPTY_PROGRESS;
      const entries = Object.values(state.activeCommits);
      const entry = entries.find((e) => e.workflowId === workflowId);
      if (!entry) return EMPTY_PROGRESS;
      const runningStep = entry.steps.find((s) => s.status === 'running');
      return { stepLabel: runningStep?.label ?? null, steps: entry.steps };
    }),
  );
}

/** Step status icon for live progress */
function StepStatusIcon({ status }: { status: string }) {
  switch (status) {
    case 'running':
      return <Spinner size="xs" tone="muted" />;
    case 'completed':
      return <Check className="icon-xs text-muted-foreground" />;
    case 'failed':
      return <X className="icon-xs text-status-error" />;
    default:
      return null;
  }
}

/** Live progress step row — only rendered for non-pending steps */
function LiveStepRow({ step }: { step: GitProgressStep }) {
  return (
    <div className="flex w-full items-start gap-2 px-3 py-1">
      <div className="mt-0.5 shrink-0">
        <StepStatusIcon status={step.status} />
      </div>
      <div className="min-w-0 flex-1">
        <span
          className={cn(
            'font-mono text-muted-foreground',
            step.status === 'running' && 'font-medium text-foreground',
          )}
        >
          {step.label}
        </span>
        {step.subItems && step.subItems.length > 0 && (
          <SubItemsList subItems={step.subItems} parentStatus={step.status} />
        )}
        {step.error && !(step.subItems && step.subItems.length > 0) && (
          <div className="text-status-error min-w-0 truncate">{stripAnsi(step.error)}</div>
        )}
      </div>
    </div>
  );
}

/**
 * Map from progress step IDs to the event types they correspond to.
 * A completed step is "covered" if a persisted event of the mapped type exists.
 */
const STEP_TO_EVENT_TYPES = new Map(
  Object.entries({
    unstage: ['git:unstage'],
    stage: ['git:stage'],
    hooks: ['workflow:hooks'],
    commit: ['git:commit'],
    review: ['workflow:review'],
    fix: ['workflow:fix'],
    push: ['git:push'],
    pr: ['workflow:pr'],
    merge: ['git:merge'],
  }),
);

/** Check if a progress step is already represented by a persisted event */
function isStepCoveredByEvent(stepId: string, eventTypes: Set<string>): boolean {
  const mapped = STEP_TO_EVENT_TYPES.get(stepId);
  if (!mapped) return false;
  return mapped.some((t) => eventTypes.has(t));
}

/** The steps that started and that no persisted event tells yet (none once the workflow ended). */
function getUncoveredSteps(steps: GitProgressStep[], events: ThreadEvent[]): GitProgressStep[] {
  const eventTypes = new Set<string>(events.map((e) => e.type));
  return steps.filter((s) => s.status !== 'pending' && !isStepCoveredByEvent(s.id, eventTypes));
}

/** The persisted events, then the live steps no event covers yet, or else why the workflow failed. */
function WorkflowGroupBody({
  innerEvents,
  uncoveredSteps,
  error,
}: {
  innerEvents: ThreadEvent[];
  /** Without the pending ones: a future step may never run. Empty once the workflow ended. */
  uncoveredSteps: GitProgressStep[];
  error?: string;
}) {
  return (
    <div className="border-border/40 space-y-0 border-t pt-0.5 pb-1">
      {innerEvents.map((evt) => (
        <WorkflowEventCard key={evt.id} event={evt} />
      ))}
      {uncoveredSteps.map((step) => (
        <LiveStepRow key={step.id} step={step} />
      ))}
      {error && innerEvents.length === 0 && (
        <div className="px-3 py-2">
          <ScrollArea variant="destructive" className="max-h-40">
            <pre className="text-status-error/80 p-2 font-mono text-xs wrap-break-word whitespace-pre-wrap">
              {error}
            </pre>
          </ScrollArea>
        </div>
      )}
    </div>
  );
}

export const WorkflowEventGroup = memo(function WorkflowEventGroup({
  events,
}: {
  events: ThreadEvent[];
}) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const status = getWorkflowStatus(events);
  const [open, setOpen] = useState(status.running || !!status.error);

  // Extract workflowId from the started event
  const startedEvent = events.find((e) => e.type === 'workflow:started');
  const startData = startedEvent ? parseThreadEventData(startedEvent.data) : {};
  // SAFETY: the runtime's git-workflow-service writes workflow:started with
  // `workflowId` from crypto.randomUUID(); startData is {} without that event.
  const workflowId = startData.workflowId as string | undefined;

  const activeProgress = useActiveProgress(workflowId, status.running);

  const firstEvent = events[0];
  const lastEvent = events[events.length - 1];
  const timestamp = lastEvent?.createdAt || firstEvent?.createdAt;

  // Don't count workflow:started and workflow:completed in the badge count
  const innerEvents = events.filter(
    (e) => e.type !== 'workflow:started' && e.type !== 'workflow:completed',
  );

  const uncoveredSteps = getUncoveredSteps(activeProgress.steps, innerEvents);
  const badgeCount = innerEvents.length + uncoveredSteps.length;
  const canExpand = badgeCount > 0 || !!status.error;
  const expanded = open && canExpand;

  return (
    <EventCard tone={status.tone} data-testid="workflow-event-group" padding="none">
      {/* Header row — clickable to expand/collapse */}
      <button
        type="button"
        data-testid="workflow-event-group-toggle"
        disabled={!canExpand}
        aria-expanded={canExpand ? expanded : undefined}
        onClick={() => setOpen(!expanded)}
        className={cn(
          EVENT_CARD_TOGGLE,
          expanded && 'bg-accent/20',
          'disabled:cursor-default disabled:hover:bg-transparent',
        )}
      >
        {status.running ? (
          <Spinner size="sm" tone="muted" />
        ) : (
          <EventCardIcon icon={status.icon} tone={status.tone} />
        )}
        <EventCardTitle className="shrink-0">{status.action || 'Workflow'}</EventCardTitle>
        <span
          className={cn(
            'font-medium',
            status.tone === 'error' ? 'text-status-error' : 'text-muted-foreground',
          )}
        >
          {status.label}
        </span>
        {activeProgress.stepLabel && (
          <span className="text-muted-foreground/70 truncate font-mono">
            : {activeProgress.stepLabel}
          </span>
        )}
        {canExpand && <ToolCardChevron expanded={expanded} />}
        {badgeCount > 0 && (
          <span className="bg-muted-foreground/20 text-muted-foreground inline-flex items-center justify-center rounded-full px-1.5 text-xs leading-4 font-medium">
            {badgeCount}
          </span>
        )}
        {timestamp && (
          <span className="thread-timestamp text-muted-foreground ml-auto">
            {timeAgo(timestamp, t, now)}
          </span>
        )}
      </button>

      {expanded && (
        <WorkflowGroupBody
          innerEvents={innerEvents}
          uncoveredSteps={uncoveredSteps}
          error={status.error}
        />
      )}
    </EventCard>
  );
});
