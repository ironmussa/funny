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
