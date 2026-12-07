import { useCallback, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { readMinuteTick, subscribeMinuteTick } from '@/hooks/use-minute-tick';
import { timeAgo } from '@/lib/thread-utils';

/**
 * How long ago `timestamp` was ("now", "4m", "3h"), kept fresh by the shared
 * minute clock. The component renders again only when the label changes:
 * `useMinuteTick` renders every subscriber every minute, which in a thread of
 * 900 cards blocked the main thread for 200 ms a minute, most of it for labels
 * that read the same ("3h" changes once an hour).
 */
export function useTimeAgo(timestamp: string | number | undefined): string | null {
  const { t } = useTranslation();
  const getSnapshot = useCallback(
    () => (timestamp === undefined ? null : timeAgo(timestamp, t, readMinuteTick())),
    [timestamp, t],
  );
  return useSyncExternalStore(subscribeMinuteTick, getSnapshot, getSnapshot);
}
