import { AlertTriangle, Check, Clock, Hand, type LucideIcon, X } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { WithTooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

import { CopyThreadButton } from './CopyThreadButton';
import { EventCard, EventCardBar, EventCardBody, EventCardEnd, EventCardIcon } from './EventCard';
import { formatDuration } from './format-duration';

/** Live runs report their duration; reloaded threads derive it from the turn bounds. */
function resolveDuration(duration: number, startedAt?: string | null, completedAt?: string | null) {
  if (duration > 0) return duration;
  if (!startedAt || !completedAt) return 0;
  const elapsed = new Date(completedAt).getTime() - new Date(startedAt).getTime();
  return Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0;
}

interface RunMetaProps {
  /** Render the completion time in the meta row (cards without it in their title). */
  showTime?: boolean;
  duration?: number;
  startedAt?: string | null;
  completedAt?: string | null;
  copyThreadId?: string;
  /** In-memory turn to copy instead of fetching the thread's latest turn. */
  copyMessages?: Parameters<typeof CopyThreadButton>[0]['messages'];
}

function parseTime(value?: string | null) {
  const date = value ? new Date(value) : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
}

function CompletionTime({ completedAt }: { completedAt?: string | null }) {
  const finished = parseTime(completedAt);
  if (!finished) return null;
  return (
    <WithTooltip label={finished.toLocaleString()}>
      <time dateTime={finished.toISOString()}>
        {finished.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
      </time>
    </WithTooltip>
  );
}

/** Completion time, processing time and copy action shared by every end-of-run card. */
function RunMeta({
  showTime = false,
  duration = 0,
  startedAt,
  completedAt,
  copyThreadId,
  copyMessages,
}: RunMetaProps) {
  const { t } = useTranslation();
  const elapsed = resolveDuration(duration, startedAt, completedAt);

  return (
    <>
      {showTime && <CompletionTime completedAt={completedAt} />}
      {elapsed > 0 && (
        <span className="flex items-center gap-1" data-testid="agent-run-duration">
          <Clock className="icon-xs" />
          {formatDuration(elapsed, t)}
        </span>
      )}
      {copyThreadId && (
        <CopyThreadButton key={copyThreadId} threadId={copyThreadId} messages={copyMessages} />
      )}
    </>
  );
}

const RESULT_LABEL = {
  completed: 'thread.taskCompleted',
  failed: 'thread.taskFailed',
  stopped: 'thread.taskStopped',
} as const;
const RESULT_LABEL_AT = {
  completed: 'thread.taskCompletedAt',
  failed: 'thread.taskFailedAt',
  stopped: 'thread.taskStoppedAt',
} as const;

/** The end of a run's card: when it ended, how long it took, and going on with it. */
function RunEnd({ onContinue, ...meta }: RunMetaProps & { onContinue?: () => void }) {
  const { t } = useTranslation();
  return (
    <EventCardEnd className="gap-3 whitespace-nowrap">
      <RunMeta {...meta} />
      {onContinue && (
        <Button size="xs" onClick={onContinue} data-testid="agent-run-continue">
          {t('thread.acceptContinue')}
        </Button>
      )}
    </EventCardEnd>
  );
}

export function AgentResultCard({
  status,
  cost: _cost,
  revealForSection,
  error,
  onContinue,
  ...meta
}: RunMetaProps & {
  status: 'completed' | 'failed' | 'stopped';
  cost: number;
  duration: number;
  /**
   * Turn (user message id) whose hover reveals this card. Failed and stopped
   * runs stay visible so their outcome is never hidden.
   */
  revealForSection?: string;
  error?: string;
  onContinue?: () => void;
}) {
  const { t } = useTranslation();
  const { completedAt } = meta;
  const label = parseTime(completedAt) ? (
    <Trans
      i18nKey={RESULT_LABEL_AT[status]}
      components={{ time: <CompletionTime completedAt={completedAt} /> }}
    />
  ) : (
    t(RESULT_LABEL[status])
  );

  // A finished run is plain text; failed and stopped runs keep the card to stand out.
  if (status === 'completed') {
    return (
      <div
        {...(revealForSection ? { 'data-turn-end-for': revealForSection } : {})}
        data-testid="agent-result-card"
        className={cn(
          // As tall as the line under a user's message (its icon buttons): both lines sit at
          // the same distance from the card above them.
          'text-muted-foreground flex min-h-7 flex-wrap items-center gap-2 px-1 text-xs',
          revealForSection &&
            'opacity-0 transition-opacity duration-150 focus-within:opacity-100 data-[hovered]:opacity-100 [@media(hover:none)]:opacity-100',
        )}
      >
        <EventCardIcon icon={Check} />
        <span className="font-medium">{label}</span>
        <RunEnd {...meta} />
      </div>
    );
  }

  const failed = status === 'failed';
  return (
    <EventCard tone={failed ? 'error' : 'default'} padding="none" data-testid="agent-result-card">
      <EventCardBar className="flex-wrap">
        <EventCardIcon icon={failed ? X : Hand} tone={failed ? 'error' : 'interrupted'} />
        <span className="text-foreground font-medium">{label}</span>
        <RunEnd {...meta} onContinue={onContinue} />
      </EventCardBar>
      {error && (
        <EventCardBody>
          <pre className="text-foreground/80 overflow-x-auto font-mono whitespace-pre-wrap">
            {error}
          </pre>
        </EventCardBody>
      )}
    </EventCard>
  );
}

/** A run that was cut: what happened, and going on with it. */
function CutRunCard({
  icon,
  title,
  description,
  ...end
}: RunMetaProps & {
  icon: LucideIcon;
  title: string;
  description: string;
  onContinue?: () => void;
}) {
  return (
    <EventCard padding="none">
      <EventCardBar className="flex-wrap">
        <EventCardIcon icon={icon} tone="interrupted" />
        <span className="text-foreground font-medium">{title}</span>
        <RunEnd showTime {...end} />
      </EventCardBar>
      <EventCardBody className="text-muted-foreground">{description}</EventCardBody>
    </EventCard>
  );
}

export function AgentInterruptedCard(props: RunMetaProps & { onContinue?: () => void }) {
  const { t } = useTranslation();
  return (
    <CutRunCard
      icon={AlertTriangle}
      title={t('thread.taskInterrupted')}
      description={t('thread.serverRestarted')}
      {...props}
    />
  );
}

export function AgentStoppedCard(props: RunMetaProps & { onContinue?: () => void }) {
  const { t } = useTranslation();
  return (
    <CutRunCard
      icon={Hand}
      title={t('thread.taskStopped')}
      description={t('thread.manuallyStopped')}
      {...props}
    />
  );
}
