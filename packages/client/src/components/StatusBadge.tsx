import type { ThreadStatus } from '@funny/shared';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/spinner';
import { WithTooltip } from '@/components/ui/tooltip';
import { getDisplayThreadStatus, getStatusLabels, statusConfig } from '@/lib/thread-utils';
import { cn } from '@/lib/utils';
import { useRunnerStatusStore } from '@/stores/runner-status-store';

export function StatusBadge({
  status,
  variant = 'badge',
}: {
  status: ThreadStatus;
  variant?: 'badge' | 'icon';
}) {
  const { t } = useTranslation();
  const runnerStatus = useRunnerStatusStore((s) => s.status);
  // Mirror desktop: a running thread on a dead runner shows as runner_offline,
  // and the icon/color come from the shared statusConfig source of truth.
  const displayStatus = getDisplayThreadStatus(status, runnerStatus);
  const cfg = statusConfig[displayStatus] ?? statusConfig.pending;
  const Icon = cfg.icon;
  const statusLabels = { ...getStatusLabels(t), completed: t('thread.status.done') };

  if (variant === 'icon') {
    return (
      <WithTooltip label={statusLabels[displayStatus]}>
        <span
          role="img"
          aria-label={statusLabels[displayStatus]}
          className="inline-flex shrink-0 items-center"
        >
          {cfg.spinner ? (
            <Spinner icon={Icon} size="3.5" tone={cfg.spinner} aria-hidden />
          ) : (
            // oxlint-disable-next-line shadcn/require-static-classes -- statusConfig has 24 status entries; inlining would be unreadable
            <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', cfg.className)} />
          )}
        </span>
      </WithTooltip>
    );
  }

  return (
    <span
      className={cn(
        'bg-muted/50 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
        cfg.className,
      )}
    >
      {cfg.spinner ? (
        <Spinner icon={Icon} size="3" tone={cfg.spinner} aria-hidden />
      ) : (
        // oxlint-disable-next-line shadcn/require-static-classes -- statusConfig has 24 status entries; inlining would be unreadable
        <Icon className={cn('size-3 shrink-0', cfg.className)} />
      )}
      {statusLabels[displayStatus]}
    </span>
  );
}
