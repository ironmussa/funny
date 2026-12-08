import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { formatDuration } from '@/components/thread/format-duration';
import { useTimeAgo } from '@/hooks/use-time-ago';

/** The current time, refreshed every second while `enabled`. */
function useSecondTick(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [enabled]);
  return now;
}

/**
 * How long a group of calls has taken, from its first call's start: up to now
 * while one of its calls runs (refreshed every second), else up to its last
 * call's start (a call's end time is not recorded).
 */
export function useToolGroupTotalTime(
  firstTimestamp: string | undefined,
  lastTimestamp: string | undefined,
  running: boolean,
): string | null {
  const { t } = useTranslation();
  const secondNow = useSecondTick(running && !!firstTimestamp);
  return useMemo(() => {
    if (!firstTimestamp) return null;
    const started = new Date(firstTimestamp).getTime();
    const ended = running ? secondNow : new Date(lastTimestamp ?? firstTimestamp).getTime();
    if (!Number.isFinite(started) || !Number.isFinite(ended)) return null;
    return formatDuration(Math.max(0, ended - started), t);
  }, [firstTimestamp, lastTimestamp, running, t, secondNow]);
}

/**
 * The time a tool card's header shows: while the call runs, how long it has
 * been running ("1m 5s", refreshed every second); once it is done, how long
 * ago it ran ("now", "4m").
 */
export function useToolCallTime(timestamp: string | undefined, running: boolean): string | null {
  const { t } = useTranslation();
  const ago = useTimeAgo(timestamp);
  const secondNow = useSecondTick(running && !!timestamp);
  return useMemo(() => {
    if (!timestamp) return null;
    if (running) {
      const started = new Date(timestamp).getTime();
      if (Number.isFinite(started)) return formatDuration(Math.max(0, secondNow - started), t);
    }
    return ago;
  }, [timestamp, running, t, ago, secondNow]);
}
