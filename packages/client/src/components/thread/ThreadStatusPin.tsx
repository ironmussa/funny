import type { Thread } from '@funny/shared';
import { CircleMinus, Clock, Loader2, Pin, PinOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { HeldMessageIcon } from '@/components/thread/activity-icons';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { threadActivityTooltip, type ThreadActivityView } from '@/hooks/use-thread-activity';
import {
  threadStatusLabel,
  useThreadStatusRest,
  type ThreadStatusRest,
} from '@/hooks/use-thread-status-rest';
import { statusConfig, type DisplayThreadStatus, type StatusGlyphConfig } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';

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
  size?: GlyphSize;
  onPin?: (pinned: boolean) => void;
  hoverGroup: ThreadStatusPinHoverGroup;
  showStatusTooltip?: boolean;
  className?: string;
}

/** `sm`: a step smaller, for the thread rows and the factory's phase cards. */
export type GlyphSize = 'default' | 'sm';

const ICON_CLASS: Record<GlyphSize, string> = { default: 'icon-sm', sm: 'icon-xs' };
const DOT_CLASS: Record<GlyphSize, string> = { default: 'size-2', sm: 'size-1.5' };
const SPINNER_SIZE = { default: 'sm', sm: 'xs' } as const;

export function ThreadStatusPin({
  thread,
  size = 'default',
  onPin,
  hoverGroup,
  showStatusTooltip = false,
  className,
}: ThreadStatusPinProps) {
  const { t } = useTranslation();
  const canPin = !!onPin;
  const { rest, displayStatus, activity } = useThreadStatusRest(thread, { canPin });
  const hideOnHover = canPin ? HIDE_ON_HOVER[hoverGroup] : '';
  const showOnHover = SHOW_ON_HOVER[hoverGroup];

  const statusIcon = (
    <ThreadStatusGlyph
      thread={thread}
      displayStatus={displayStatus}
      activity={activity}
      withTooltip={showStatusTooltip}
      size={size}
    />
  );

  return (
    // inline-flex, not a bare inline span: an inline span ignores `size-3.5`, so
    // the box collapses to 0×0 and the absolutely positioned icon disappears.
    <span className={cn('relative inline-flex size-3.5 shrink-0', className)}>
      <ThreadPinRest
        rest={rest}
        thread={thread}
        hideOnHover={hideOnHover}
        onUnpin={() => onPin?.(false)}
        statusIcon={statusIcon}
        withTooltip={showStatusTooltip}
        size={size}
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

/**
 * The status of a thread row, in place of its time: the pin's glyphs, smaller.
 * It has no tooltip (the row's actions cover it on hover); the row says it in
 * words, so the glyph itself is hidden from assistive technology.
 */
export function ThreadRowStatusGlyph({
  thread,
  status,
}: {
  thread: Thread;
  status: ThreadStatusRest;
}) {
  return (
    <span aria-hidden="true" className="flex items-center justify-center">
      {status.rest === 'held' && (
        <HeldMessageGlyph threadId={thread.id} withTooltip={false} size="sm" />
      )}
      {status.rest === 'unread' && (
        <span data-testid={`thread-unread-dot-${thread.id}`}>
          <UnreadDot size="sm" />
        </span>
      )}
      {status.rest === 'status' && (
        <ThreadStatusGlyph
          thread={thread}
          displayStatus={status.displayStatus}
          activity={status.activity}
          withTooltip={false}
          size="sm"
        />
      )}
    </span>
  );
}

/** The same dot for a row that is not a thread's (an automation run of the inbox). */
export function RowStatusDot({ status }: { status: 'running' | 'waiting' | 'failed' | 'unread' }) {
  return (
    <span aria-hidden="true" className="flex items-center justify-center" data-state={status}>
      {status === 'unread' ? (
        <UnreadDot size="sm" />
      ) : (
        <StatusGlyph cfg={statusConfig[status]} size="sm" />
      )}
    </span>
  );
}

/** Something new in a thread the user has not opened since. */
function UnreadDot({ size }: { size: GlyphSize }) {
  return <span className={cn('bg-thread-dot-info block rounded-full', DOT_CLASS[size])} />;
}

/** The pin's glyph at rest (hidden on hover where the pin toggle shows). */
function ThreadPinRest({
  rest,
  thread,
  hideOnHover,
  onUnpin,
  statusIcon,
  withTooltip,
  size,
}: {
  rest: ThreadStatusRest['rest'];
  thread: Thread;
  hideOnHover: string;
  onUnpin: () => void;
  statusIcon: ReactNode;
  withTooltip: boolean;
  size: GlyphSize;
}) {
  const { t } = useTranslation();
  const box = cn('absolute inset-0 flex items-center justify-center', hideOnHover);
  if (rest === 'held') {
    return (
      <span className={box}>
        <HeldMessageGlyph threadId={thread.id} withTooltip={withTooltip} size={size} />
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
        <UnreadDot size={size} />
      </span>
    );
  }
  return <span className={box}>{statusIcon}</span>;
}

/** Another thread's message waits for the owner to send it to the agent or discard it. */
export function HeldMessageGlyph({
  threadId,
  withTooltip,
  size = 'default',
}: {
  threadId: string;
  withTooltip: boolean;
  size?: GlyphSize;
}) {
  const { t } = useTranslation();
  const glyph = (
    <HeldMessageIcon
      className={ICON_CLASS[size]}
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
  size = 'default',
}: {
  thread: Thread;
  displayStatus: DisplayThreadStatus;
  activity: ThreadActivityView;
  withTooltip: boolean;
  size?: GlyphSize;
}) {
  return activity.activity === 'none' ? (
    <ThreadStatusIcon
      threadId={thread.id}
      displayStatus={displayStatus}
      withTooltip={withTooltip}
      size={size}
    />
  ) : (
    <ThreadActivityIcon
      threadId={thread.id}
      view={activity}
      withTooltip={withTooltip}
      size={size}
    />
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
  size,
}: {
  threadId: string;
  displayStatus: DisplayThreadStatus;
  withTooltip: boolean;
  size: GlyphSize;
}) {
  const { t } = useTranslation();
  const cfg = statusConfig[displayStatus] ?? statusConfig.pending;
  const glyph =
    displayStatus === 'stopped' ? (
      <span
        className={cn('bg-thread-dot-stopped block rounded-full', DOT_CLASS[size])}
        data-testid={`thread-stopped-dot-${threadId}`}
      />
    ) : (
      <StatusGlyph cfg={cfg} size={size} />
    );
  if (!withTooltip) return glyph;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{glyph}</TooltipTrigger>
      <TooltipContent side="top">{threadStatusLabel(t, displayStatus)}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A status icon, plus the dot shown in its place when the status has one
 * (`dotClassName`). Both render; the dot is visible inside `.status-glyph-dots`
 * (globals.css), the icon anywhere else.
 */
function StatusGlyph({
  cfg,
  size,
  testId,
  activity,
}: {
  cfg: StatusGlyphConfig;
  size: GlyphSize;
  testId?: string;
  activity?: string;
}) {
  const StatusIcon = cfg.icon;
  if (!cfg.dotClassName) {
    return cfg.spinner ? (
      <Spinner
        icon={StatusIcon}
        size={SPINNER_SIZE[size]}
        tone={cfg.spinner}
        data-testid={testId}
        data-activity={activity}
      />
    ) : (
      <StatusIcon
        // oxlint-disable-next-line shadcn/require-static-classes -- the color comes from statusConfig (one entry per status)
        className={cn(ICON_CLASS[size], cfg.className)}
        data-testid={testId}
        data-activity={activity}
      />
    );
  }
  return (
    <span className="inline-flex items-center justify-center">
      {cfg.spinner ? (
        // No display utility here: `.status-glyph-dots` hides `.status-glyph-icon`
        // from the base layer, and any utility (`inline-flex`) would win over it.
        <span className="status-glyph-icon" data-testid={testId} data-activity={activity}>
          <Spinner icon={StatusIcon} size={SPINNER_SIZE[size]} tone={cfg.spinner} />
        </span>
      ) : (
        <StatusIcon
          // oxlint-disable-next-line shadcn/require-static-classes -- the color comes from statusConfig (one entry per status)
          className={cn('status-glyph-icon', ICON_CLASS[size], cfg.className)}
          data-testid={testId}
          data-activity={activity}
        />
      )}
      {/* The blink is on an inner element: `content-visibility` stops the
          animations of what an element contains, not its own, and a dot that
          blinks out of view costs a frame of the whole page each time. */}
      <span className={cn('status-glyph-dot [content-visibility:auto]', DOT_CLASS[size])}>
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
 * Where statuses show as dots, the working run shows the running dot, like any
 * other thread in progress.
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
  size,
}: {
  threadId: string;
  view: ThreadActivityView;
  withTooltip: boolean;
  size: GlyphSize;
}) {
  const { t } = useTranslation();
  if (view.activity === 'none') return null;
  const activityCfg = ACTIVITY_GLYPH[view.activity];
  const glyph = (
    <StatusGlyph
      cfg={activityCfg}
      size={size}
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
