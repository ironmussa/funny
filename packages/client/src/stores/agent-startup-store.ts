import type { WSStartupData } from '@funny/shared';

import { createThreadKeyedStore } from './thread-keyed-store';

/** A start step as received, with when its oldest running hook started on this clock. */
export interface AgentStartupStep extends WSStartupData {
  /** Epoch ms (browser clock) when the oldest hook still running started. */
  hookRunningSince?: number;
}

/**
 * The runner sends how long the oldest running hook had run; turning it into a
 * start time on the browser's clock lets the label keep counting between steps
 * without comparing the two machines' clocks.
 */
function withRunningSince(step: WSStartupData): AgentStartupStep {
  if (step.hookWaitMs === undefined) return step;
  return { ...step, hookRunningSince: Date.now() - step.hookWaitMs };
}

/**
 * Which step of its start an agent is on (`agent:startup`): the runner's
 * preparation, the provider process starting, its start hooks, then the
 * request to the model. Cleared by the agent's first answer, tool call, result
 * or error, and when the thread stops running, so the working indicator falls
 * back to its plain label.
 */
export const useAgentStartupStore = createThreadKeyedStore(withRunningSince);

export function clearAgentStartup(threadId: string): void {
  useAgentStartupStore.getState().clear(threadId);
}

/** The start step of this thread's agent, while it has not answered yet. */
export function useAgentStartup(threadId: string | undefined): AgentStartupStep | undefined {
  return useAgentStartupStore((state) => (threadId ? state.byThread[threadId] : undefined));
}
