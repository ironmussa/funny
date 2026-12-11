import type { WSAgentActivityData } from '@funny/shared';

import { createThreadKeyedStore } from './thread-keyed-store';

/**
 * What a running agent is producing between its complete messages
 * (`agent:activity`): thinking, writing text, generating a tool's input, or
 * retrying the API. Never stored: cleared by the agent's next message, tool
 * call, result or error, and when the thread stops running, so the working
 * indicator falls back to its plain label.
 */
export const useAgentActivityStore = createThreadKeyedStore(
  (activity: WSAgentActivityData) => activity,
);

export function clearAgentActivity(threadId: string): void {
  useAgentActivityStore.getState().clear(threadId);
}

/** What this thread's agent is producing now, if it said. */
export function useAgentActivity(threadId: string | undefined): WSAgentActivityData | undefined {
  return useAgentActivityStore((state) => (threadId ? state.byThread[threadId] : undefined));
}
