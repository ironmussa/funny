import type { PulseStateResponse } from '@funny/shared/contracts/pulse';

import { useDataQuery } from '../hooks';
import { pulseStateQuery } from './queries';

/** The caller's live Pulse state (threadId, paused, counts, active index items). */
export function usePulseState(): PulseStateResponse | undefined {
  return useDataQuery(pulseStateQuery).data;
}

/** Number of unread pending items across Threads, Factory, Automations, and Workflows. */
export function usePulseUnreadCount(): number {
  return usePulseState()?.counts.unread ?? 0;
}
