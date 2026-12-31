import { CircleAlert, Check, CircleSlash, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { WatcherIcon } from '@/components/thread/activity-icons';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger, WithTooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * One row of the sidebar's background panel, the same in its three tabs
 * (Activity, Jobs, Watchers): the status icon, the title, how long ago, an
 * optional second line, and the row's buttons.
 */

/** What a row's icon says: an activity's, a job's or a watcher's state, as one of five. */
export type PanelRowStatus = 'running' | 'waiting' | 'succeeded' | 'failed' | 'stopped';

function StatusIcon({ status, label }: { status: PanelRowStatus; label: string }) {
  const props = { role: 'img', 'aria-label': label } as const;
  switch (status) {
    case 'running':
      return <Spinner size="sm" tone="muted" {...props} />;
    case 'waiting':
      // Only a watcher waits: its icon, as in the thread's row.
      return <WatcherIcon className="icon-sm" {...props} aria-hidden={false} />;
    case 'succeeded':
      return <Check className="icon-sm text-status-success" {...props} />;
    case 'failed':
      return <CircleAlert className="icon-sm text-destructive" {...props} />;
    default:
      return <CircleSlash className="icon-sm text-status-pending" {...props} />;
  }
}

/** A row's icon button (retry, dismiss, stop…), with its label as a tooltip. */
export function RowAction({
  label,
  testId,
  icon: Icon,
  onClick,
}: {
  label: string;
  testId: string;
  icon: LucideIcon;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-2xs"
          aria-label={label}
          data-testid={testId}
          onClick={onClick}
        >
          <Icon className="icon-sm" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export interface PanelRowProps {
  testId: string;
  status: PanelRowStatus;
  /** The status in words, read by screen readers for the icon. */
  statusLabel: string;
  title: string;
  /** The title's hover text; the title itself when absent. */
  hover?: ReactNode;
  titleTestId?: string;
  /** How long ago, at the right of the title. */
  when: string;
  /** The second line (an error, the current step), or nothing. */
  detail?: string | null;
  detailTestId?: string;
  /** Opens the row's target (a job's output); the title and time become one button. */
  onOpen?: () => void;
  openLabel?: string;
  openTestId?: string;
  /** The row's buttons, at its right edge. */
  actions?: ReactNode;
  dataStatus?: string;
}

export function PanelRow({
  testId,
  status,
  statusLabel,
  title,
  hover,
  titleTestId,
  when,
  detail,
  detailTestId,
  onOpen,
  openLabel,
  openTestId,
  actions,
  dataStatus,
}: PanelRowProps) {
  const body = (
    <>
      <div className="flex items-center gap-1.5">
        <WithTooltip label={hover ?? title}>
          <span className="truncate text-sm font-medium" data-testid={titleTestId}>
            {title}
          </span>
        </WithTooltip>
        <span className="text-muted-foreground text-2xs ml-auto shrink-0">{when}</span>
      </div>
      {detail ? (
        <WithTooltip label={detail}>
          <p
            className={cn(
              'truncate text-xs',
              status === 'failed' ? 'text-destructive' : 'text-muted-foreground',
            )}
            data-testid={detailTestId}
          >
            {detail}
          </p>
        </WithTooltip>
      ) : null}
    </>
  );

  return (
    <div
      className="hover:bg-accent group flex items-start gap-2 rounded-md px-2 py-1.5"
      data-testid={testId}
      data-status={dataStatus ?? status}
    >
      <span className="mt-0.5 shrink-0">
        <StatusIcon status={status} label={statusLabel} />
      </span>
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className="min-w-0 flex-1 cursor-pointer rounded-sm text-left"
          aria-label={openLabel}
          data-testid={openTestId}
        >
          {body}
        </button>
      ) : (
        <div className="min-w-0 flex-1">{body}</div>
      )}
      {/* The buttons (24px) overhang the title line (20px), so a row with
          buttons is as tall as one without. */}
      <div className="-my-0.5 flex shrink-0 items-center gap-0.5">{actions}</div>
    </div>
  );
}
