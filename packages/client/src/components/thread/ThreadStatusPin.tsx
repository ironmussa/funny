import type { Thread } from '@funny/shared';
import { CircleMinus, Clock, Loader2, Mail, Pin, PinOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useThreadHasHeldMessage } from '@/data/thread-messages/hooks';
import {
  threadActivityTooltip,
  useThreadActivity,
  type ThreadActivityView,
} from '@/hooks/use-thread-activity';
import {
  getDisplayThreadStatus,
  statusConfig,
  type DisplayThreadStatus,
  type StatusGlyphConfig,
} from '@/lib/thread-utils';
import { cn } from '@/lib/utils';
import { useRunnerStatusStore } from '@/stores/runner-status-store';
import { isThreadUnread, useThreadReadStore } from '@/stores/thread-read-store';

export type ThreadStatusPinHoverGroup = 'thread' | 'card' | 'row';

// Static Tailwind class maps — listed literally so Tailwind's scanner picks
// them up. Parent element must declare the matching `group/<name>` class.
const HIDE_ON_HOVER: Record<ThreadStatusPinHoverGroup, string> = {
  thread: 'group-hover/thread:hidden',
  card: 'group-hover/card:hidden',
  row: 'group-hover/row:hidden',
};

const SHOW_ON_HOVER: Record<ThreadStatusPinHoverGroup, string> = {
  thread: 'group-hover/thread:flex',
  card: 'group-hover/card:flex',
  row: 'group-hover/row:flex',
};

export interface ThreadStatusPinProps {
  thread: Thread;
  onPin?: (pinned: boolean) => void;
  hoverGroup: ThreadStatusPinHoverGroup;
  showStatusTooltip?: boolean;
  className?: string;
}

const BUSY_DISPLAY_STATUSES: ReadonlySet<DisplayThreadStatus> = new Set([
  'running',
  'setting_up',
  'pending',
]);

/**
 * Whether the pin shows the "busy" affordances (no pin, no unread dot). Not once
 * the runner drops: the thread is effectively paused, and the user should be
 * able to pin or notice unread messages meanwhile. A factory run working
 * outside the agent (CI, merge) keeps the thread busy too.
 */
function isPinBusy(displayStatus: DisplayThreadStatus, activity: ThreadActivityView): boolean {
  return BUSY_DISPLAY_STATUSES.has(displayStatus) || activity.activity === 'factory';
}

export function ThreadStatusPin({
  thread,
  onPin,
  hoverGroup,
  showStatusTooltip = false,
  className,
}: ThreadStatusPinProps) {
  const { t } = useTranslation();
  const runnerStatus = useRunnerStatusStore((s) => s.status);
  const displayStatus = getDisplayThreadStatus(thread.status, runnerStatus);
  const activity = useThreadActivity(thread);
  const isBusy = isPinBusy(displayStatus, activity);
  const canPin = !!onPin;
  const showPinRest = canPin && thread.pinned && !isBusy;
  const hideOnHover = canPin ? HIDE_ON_HOVER[hoverGroup] : '';
  const showOnHover = SHOW_ON_HOVER[hoverGroup];
  const isUnread = useThreadReadStore((s) =>
    isThreadUnread(s.readAt, thread.id, thread.completedAt),
  );
  // A failed thread shows its failure, read or not: the unread dot said only
  // "something new" and the failure showed after the thread was opened.
  const showUnreadDot = isUnread && !isBusy && !showPinRest && displayStatus !== 'failed';
  const hasHeldMessage = useThreadHasHeldMessage(thread.id);

  const statusIcon = (
    <ThreadStatusGlyph
      thread={thread}
      displayStatus={displayStatus}
      activity={activity}
      withTooltip={showStatusTooltip}
    />
  );

  return (
    // inline-flex, not a bare inline span: an inline span ignores `size-3.5`, so
    // the box collapses to 0×0 and the absolutely positioned icon disappears.
    <span className={cn('relative inline-flex size-3.5 shrink-0', className)}>
      <ThreadPinRest
        rest={pinRest(hasHeldMessage, !!showPinRest, showUnreadDot)}
        thread={thread}
        hideOnHover={hideOnHover}
        onUnpin={() => onPin?.(false)}
        statusIcon={statusIcon}
        withTooltip={showStatusTooltip}
      />
      {canPin && (
        <button
          type="button"
          aria-label={
            thread.pinned ? t('thread.unpin', 'Unpin thread') : t('thread.pin', 'Pin thread')
          }
          className={cn(
            'absolute inset-0 hidden cursor-pointer items-center justify-center p-0 text-muted-foreground hover:text-foreground',
            showOnHover,
          )}
          onClick={(e) => {
            e.stopPropagation();
            onPin!(!thread.pinned);
          }}
          data-testid={`thread-pin-toggle-${thread.id}`}
        >
          {thread.pinned ? <PinOff className="icon-sm" /> : <Pin className="icon-sm" />}
        </button>
      )}
    </span>
  );
}

/** What the pin shows at rest, in order: a held message, the pin, the unread dot, the status. */
type PinRest = 'held' | 'pinned' | 'unread' | 'status';

function pinRest(hasHeldMessage: boolean, showPinRest: boolean, showUnreadDot: boolean): PinRest {
  // A message from another thread waits for the owner's send or discard: it
  // needs the user whatever the thread is doing, so it wins over every glyph.
  if (hasHeldMessage) return 'held';
  if (showPinRest) return 'pinned';
  if (showUnreadDot) return 'unread';
  return 'status';
}

/** The pin's glyph at rest (hidden on hover where the pin toggle shows). */
function ThreadPinRest({
  rest,
  thread,
  hideOnHover,
  onUnpin,
  statusIcon,
  withTooltip,
}: {
  rest: PinRest;
  thread: Thread;
  hideOnHover: string;
  onUnpin: () => void;
  statusIcon: ReactNode;
  withTooltip: boolean;
}) {
  const { t } = useTranslation();
  const box = cn('absolute inset-0 flex items-center justify-center', hideOnHover);
  if (rest === 'held') {
    return (
      <span className={box}>
        <HeldMessageGlyph threadId={thread.id} withTooltip={withTooltip} />
      </span>
    );
  }
  if (rest === 'pinned') {
    return (
      <button
        type="button"
        aria-label={t('thread.unpin', 'Unpin thread')}
        className={cn(box, 'p-0 text-muted-foreground')}
        onClick={(event) => {
          event.stopPropagation();
          onUnpin();
        }}
      >
        <Pin className="icon-sm" />
      </button>
    );
  }
  if (rest === 'unread') {
    return (
      <span className={box} data-testid={`thread-unread-dot-${thread.id}`}>
        <span className="bg-status-info block size-2 rounded-full" />
      </span>
    );
  }
  return <span className={box}>{statusIcon}</span>;
}

/** Another thread's message waits for the owner to send it to the agent or discard it. */
function HeldMessageGlyph({ threadId, withTooltip }: { threadId: string; withTooltip: boolean }) {
  const { t } = useTranslation();
  const glyph = (
    <Mail
      className="icon-sm text-status-warning"
      data-testid={`thread-held-message-${threadId}`}
      aria-label={t('threadMessages.heldIndicator')}
    />
  );
  if (!withTooltip) return glyph;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{glyph}</TooltipTrigger>
      <TooltipContent side="top">{t('threadMessages.heldIndicator')}</TooltipContent>
    </Tooltip>
  );
}

function ThreadStatusGlyph({
  thread,
  displayStatus,
  activity,
  withTooltip,
}: {
  thread: Thread;
  displayStatus: DisplayThreadStatus;
  activity: ThreadActivityView;
  withTooltip: boolean;
}) {
  return activity.activity === 'none' ? (
    <ThreadStatusIcon
      threadId={thread.id}
      displayStatus={displayStatus}
      withTooltip={withTooltip}
    />
  ) : (
    <ThreadActivityIcon threadId={thread.id} view={activity} withTooltip={withTooltip} />
  );
}

/**
 * The status icon for a thread. A stopped thread renders as a red dot (same
 * shape as the unread dot) instead of the stop icon.
 */
function ThreadStatusIcon({
  threadId,
  displayStatus,
  withTooltip,
}: {
  threadId: string;
  displayStatus: ReturnType<typeof getDisplayThreadStatus>;
  withTooltip: boolean;
}) {
  const { t } = useTranslation();
  const cfg = statusConfig[displayStatus] ?? statusConfig.pending;
  const glyph =
    displayStatus === 'stopped' ? (
      <span
        className="bg-status-error block size-2 rounded-full"
        data-testid={`thread-stopped-dot-${threadId}`}
      />
    ) : (
      <StatusGlyph cfg={cfg} />
    );
  if (!withTooltip) return glyph;
  const label =
    displayStatus === 'runner_offline'
      ? t('thread.status.runnerOffline', { defaultValue: 'Runner offline' })
      : t(`thread.status.${displayStatus}`);
  return (
    <Tooltip>
      <TooltipTrigger asChild>{glyph}</TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A status icon, plus the dot a theme may show in its place when the status has
 * one (`dotClassName`). Both render; `.status-glyph-dots` in globals.css picks
 * which one is visible, so no component has to know the active theme.
 */
function StatusGlyph({
  cfg,
  testId,
  activity,
}: {
  cfg: StatusGlyphConfig;
  testId?: string;
  activity?: string;
}) {
  const StatusIcon = cfg.icon;
  if (!cfg.dotClassName) {
    return cfg.spinner ? (
      <Spinner
        icon={StatusIcon}
        size="sm"
        tone={cfg.spinner}
        data-testid={testId}
        data-activity={activity}
      />
    ) : (
      <StatusIcon
        // oxlint-disable-next-line shadcn/require-static-classes -- the color comes from statusConfig (one entry per status)
        className={cn('icon-sm', cfg.className)}
        data-testid={testId}
        data-activity={activity}
      />
    );
  }
  return (
    <span className="inline-flex items-center justify-center">
      {cfg.spinner ? (
        // No display utility here: a dot theme hides `.status-glyph-icon` from
        // the base layer, and any utility (`inline-flex`) would win over it.
        <span className="status-glyph-icon" data-testid={testId} data-activity={activity}>
          <Spinner icon={StatusIcon} size="sm" tone={cfg.spinner} />
        </span>
      ) : (
        <StatusIcon
          // oxlint-disable-next-line shadcn/require-static-classes -- the color comes from statusConfig (one entry per status)
          className={cn('status-glyph-icon icon-sm', cfg.className)}
          data-testid={testId}
          data-activity={activity}
        />
      )}
      {/* The blink is on an inner element: `content-visibility` stops the
          animations of what an element contains, not its own, and a dot that
          blinks out of view costs a frame of the whole page each time. */}
      <span className="status-glyph-dot size-2 [content-visibility:auto]">
        <span
          data-slot="status-dot"
          // oxlint-disable-next-line shadcn/require-static-classes -- the fill comes from statusConfig (one entry per status)
          className={cn('block size-full rounded-full', cfg.dotClassName)}
        />
      </span>
    </span>
  );
}

/**
 * How a thread's factory activity reads: a spinner in the info tone while the
 * run works (apart from the agent's own), a clock while it waits for the
 * member, the thread's own error icon once its pipeline stopped on an error, and
 * a muted minus once it ended without a merge and without an error (stopped, no
 * change), so it does not read as done.
 * A theme that shows dots (Minimal) shows the working run as the running dot,
 * like any other thread in progress.
 */
const ACTIVITY_GLYPH: Record<Exclude<ThreadActivityView['activity'], 'none'>, StatusGlyphConfig> = {
  factory: {
    icon: Loader2,
    className: 'text-status-info',
    spinner: 'info',
    dotClassName: statusConfig.running.dotClassName,
  },
  'factory-attention': { icon: Clock, className: 'text-status-warning' },
  'factory-failed': statusConfig.failed,
  'factory-ended': { icon: CircleMinus, className: 'text-muted-foreground' },
};

/**
 * The status icon of a thread whose factory run is working outside the agent
 * (a spinner in the info tone, so it reads apart from the agent's own) or
 * waiting for the member.
 */
function ThreadActivityIcon({
  threadId,
  view,
  withTooltip,
}: {
  threadId: string;
  view: ThreadActivityView;
  withTooltip: boolean;
}) {
  const { t } = useTranslation();
  if (view.activity === 'none') return null;
  const activityCfg = ACTIVITY_GLYPH[view.activity];
  const glyph = (
    <StatusGlyph
      cfg={activityCfg}
      testId={`thread-factory-activity-${threadId}`}
      activity={view.activity}
    />
  );
  const label = threadActivityTooltip(t, view);
  if (!withTooltip || !label) return glyph;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{glyph}</TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}
