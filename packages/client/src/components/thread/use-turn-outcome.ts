import type { TurnOutcomeEventData } from '@funny/shared';
import { useMemo } from 'react';

import { turnOutcomesFromEvents } from '@/lib/turn-outcomes-from-events';
import { useThreadStore } from '@/stores/thread-store';

/**
 * How the run of one user message ended, as the thread recorded it; undefined
 * while it runs and for older turns. Keyed by thread id (not ThreadProvider),
 * so every host of a conversation works.
 */
export function useTurnOutcome(
  threadId: string | undefined,
  userMessageId: string | undefined,
): TurnOutcomeEventData | undefined {
  const threadEvents = useThreadStore((s) =>
    threadId ? s.threadDataById[threadId]?.threadEvents : undefined,
  );
  const outcomes = useMemo(() => turnOutcomesFromEvents(threadEvents), [threadEvents]);
  return userMessageId ? outcomes.get(userMessageId) : undefined;
}
