/**
 * The board's clock. A board puts its `now` (the minute tick) here, and only
 * the time labels read it: when the minute changes, they render again and the
 * memoized cards around them do not (a factory board re-rendered every card
 * each minute, 200 ms and more).
 */
import { createContext, useContext } from 'react';
import { useTranslation } from 'react-i18next';

import { readMinuteTick } from '@/hooks/use-minute-tick';
import { timeAgo } from '@/lib/thread-utils';

export const FactoryNowContext = createContext<number | null>(null);

/** The board's `now`; the shared clock's last value outside a board. */
export function useFactoryNow(): number {
  return useContext(FactoryNowContext) ?? readMinuteTick();
}

/** "5m ago" from `at`, against the board's clock. */
export function FactoryTimeAgo({ at }: { at: string | number }) {
  const { t } = useTranslation();
  return <>{timeAgo(at, t, useFactoryNow())}</>;
}
