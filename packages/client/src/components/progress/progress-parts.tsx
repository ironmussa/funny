import { Check, CircleIcon, Loader2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

// Pieces shared by the live progress widgets (test-progress, task-progress).

export type TFunction = ReturnType<typeof useTranslation>['t'];

export type ProgressStatus = 'queued' | 'running' | 'passed' | 'failed';

/** Result colors, as in vitest / jest: pass green, fail red, skip / warn yellow-amber. */
export const TONE = {
  passed: 'text-status-success',
  failed: 'text-status-error',
  skipped: 'text-status-warning',
} as const;

/** The color of a progress bar for its run: running blue, passed green, failed red. */
export const BAR_TONE = {
  queued: 'info',
  running: 'info',
  passed: 'success',
  failed: 'error',
} as const satisfies Record<ProgressStatus, 'info' | 'success' | 'error'>;

const STATUS_ICON: Record<ProgressStatus, typeof CircleIcon> = {
  queued: CircleIcon,
  running: Loader2,
  passed: Check,
  failed: X,
};

export function StatusIcon({ status, className }: { status: ProgressStatus; className?: string }) {
  const Glyph = STATUS_ICON[status];
  if (status === 'running') {
    // oxlint-disable-next-line shadcn/require-static-classes -- the caller's layout classes
    return <Spinner size="3.5" tone="primary" className={className} aria-hidden />;
  }
  return (
    <Glyph
      className={cn(
        'size-3.5 shrink-0',
        status === 'queued' && 'text-muted-foreground',
        status === 'passed' && TONE.passed,
        status === 'failed' && TONE.failed,
        className,
      )}
      aria-hidden
    />
  );
}

export function formatDuration(ms: number, t: TFunction): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return t('duration.seconds', { count: total });
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return t('duration.minutesSeconds', { minutes, seconds: total % 60 });
  return t('duration.hoursMinutes', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/** Re-renders every second while `running`, so elapsed times tick. */
export function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [running]);
  return now;
}

/** Elapsed time of a run: until it finished, or until now while running. */
export function runElapsed(
  run: { status: string; startedAt: number; updatedAt: number; finishedAt?: number },
  now: number,
): number {
  const end = run.finishedAt ?? (run.status === 'running' ? now : run.updatedAt);
  return end - run.startedAt;
}

/** A spinner and label at the size of the tool cards (`LoadingState` is pane-sized). */
export function ProgressLoading({
  label,
  testId,
  spinning = true,
}: {
  label: string;
  testId: string;
  /** `false` shows the icon still: nothing is being loaded yet. */
  spinning?: boolean;
}) {
  return (
    <div className="text-muted-foreground flex items-center gap-2 text-xs" data-testid={testId}>
      <Spinner size="3.5" tone="subtle" spinning={spinning} aria-hidden />
      {label}
    </div>
  );
}

/** What a progress block shows before its first snapshot, or when it has none. */
export function ProgressFileFallback({
  kind,
  path,
  testIdPrefix,
  reading,
}: {
  kind: 'loading' | 'error';
  path: string | null;
  testIdPrefix: string;
  /**
   * The block reads its file: `false` while it waits to come near the visible
   * area. A transcript mounts every block, and a thread with 49 of them kept 49
   * spinners turning offscreen: about half of the main thread on a large page,
   * with nothing loading.
   */
  reading: boolean;
}) {
  const { t } = useTranslation();
  if (kind === 'loading') {
    return (
      <ProgressLoading
        label={t('progressFile.loading')}
        testId={`${testIdPrefix}-loading`}
        spinning={reading}
      />
    );
  }
  return (
    <div
      data-testid={`${testIdPrefix}-error`}
      className="text-muted-foreground rounded-md border border-dashed p-3 text-xs"
    >
      {path ? t('progressFile.unreadable', { path }) : t('progressFile.invalidFence')}
    </div>
  );
}
