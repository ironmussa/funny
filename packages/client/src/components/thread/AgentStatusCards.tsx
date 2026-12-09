import { Check, Hand, Clock, AlertTriangle, Play } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';

import { WithTooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

import { CopyThreadButton } from './CopyThreadButton';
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

const RESULT_STYLE = {
  completed: {
    Icon: Check,
    card: '',
    icon: 'text-muted-foreground',
    text: 'text-muted-foreground',
  },
  stopped: {
    Icon: Hand,
    card: 'border-border bg-secondary',
    icon: 'text-status-interrupted',
    text: 'text-foreground',
  },
  // An error reads red on its icon, matching the failed thread's dot in the sidebar.
  failed: {
    Icon: AlertTriangle,
    card: 'border-border bg-secondary',
    icon: 'text-status-error',
    text: 'text-foreground',
  },
};

export function AgentResultCard({
  status,
  cost: _cost,
  duration,
  startedAt,
  completedAt,
  copyThreadId,
  copyMessages,
  revealForSection,
  error,
  onContinue,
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
  const isSuccess = status === 'completed';
  const style = RESULT_STYLE[status];
  const Icon = style.Icon;
  const revealOnHover = isSuccess && !!revealForSection;
  const time = <CompletionTime completedAt={completedAt} />;
  const hasTime = !!parseTime(completedAt);

  return (
    <div
      {...(revealOnHover ? { 'data-turn-end-for': revealForSection } : {})}
      data-testid="agent-result-card"
      className={cn(
        'text-xs flex flex-col gap-2',
        // A finished run is plain text; failed and stopped runs keep the card to stand out.
        isSuccess ? 'px-1 py-1' : cn('rounded-lg border px-3 py-1.5', style.card),
        revealOnHover &&
          'opacity-0 transition-opacity duration-150 focus-within:opacity-100 data-[hovered]:opacity-100 [@media(hover:none)]:opacity-100',
      )}
    >
      <div className="flex flex-wrap items-center gap-3">
        <Icon
          className={cn(
            'icon-base shrink-0',
            // oxlint-disable-next-line shadcn/require-static-classes -- style.icon comes from a static RESULT_STYLE map
            style.icon,
          )}
        />
        <span
          className={cn(
            'font-medium',
            // oxlint-disable-next-line shadcn/require-static-classes -- style.text comes from a static RESULT_STYLE map
            style.text,
          )}
        >
          {hasTime ? (
            <Trans i18nKey={RESULT_LABEL_AT[status]} components={{ time }} />
          ) : (
            t(RESULT_LABEL[status])
          )}
        </span>
        <div className="text-muted-foreground ml-auto flex shrink-0 items-center gap-3 whitespace-nowrap">
          <RunMeta
            duration={duration}
            startedAt={startedAt}
            completedAt={completedAt}
            copyThreadId={copyThreadId}
            copyMessages={copyMessages}
          />
          {!isSuccess && onContinue && (
            <button
              onClick={onContinue}
              className="bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors"
            >
              <Play className="icon-xs" />
              {t('thread.acceptContinue')}
            </button>
          )}
        </div>
      </div>
      {!isSuccess && error && (
        <pre className="text-2xs text-foreground/80 overflow-x-auto pl-7 font-mono whitespace-pre-wrap">
          {error}
        </pre>
      )}
    </div>
  );
}

export function AgentInterruptedCard({
  onContinue,
  ...meta
}: RunMetaProps & { onContinue?: () => void }) {
  const { t } = useTranslation();

  return (
    <div className="border-border bg-secondary flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-xs">
      <AlertTriangle className="icon-base text-status-interrupted shrink-0" />
      <div className="min-w-48 flex-1">
        <span className="text-foreground font-medium">{t('thread.taskInterrupted')}</span>
        <p className="text-muted-foreground mt-0.5">{t('thread.serverRestarted')}</p>
      </div>
      <div className="text-muted-foreground ml-auto flex shrink-0 items-center gap-3 whitespace-nowrap">
        <RunMeta showTime {...meta} />
        {onContinue && (
          <button
            onClick={onContinue}
            className="bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors"
          >
            <Play className="icon-xs" />
            {t('thread.acceptContinue')}
          </button>
        )}
      </div>
    </div>
  );
}

export function AgentStoppedCard({
  onContinue,
  ...meta
}: RunMetaProps & { onContinue?: () => void }) {
  const { t } = useTranslation();

  return (
    <div className="border-border bg-secondary flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-xs">
      <Hand className="icon-base text-status-interrupted shrink-0" />
      <div className="min-w-48 flex-1">
        <span className="text-foreground font-medium">{t('thread.taskStopped')}</span>
        <p className="text-muted-foreground mt-0.5">{t('thread.manuallyStopped')}</p>
      </div>
      <div className="text-muted-foreground ml-auto flex shrink-0 items-center gap-3 whitespace-nowrap">
        <RunMeta showTime {...meta} />
        {onContinue && (
          <button
            onClick={onContinue}
            className="bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors"
          >
            <Play className="icon-xs" />
            {t('thread.acceptContinue')}
          </button>
        )}
      </div>
    </div>
  );
}
