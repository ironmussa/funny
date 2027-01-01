import type { AgentProvider } from '@funny/shared';
import { getProviderDescriptor } from '@funny/shared/provider-descriptors';

interface ColdPathInput {
  thread:
    | {
        sessionId?: string | null;
        contextRecoveryReason?: string | null;
        mergedAt?: string | null;
      }
    | null
    | undefined;
  isRunning: boolean;
  provider: AgentProvider;
}

/**
 * Decide whether to force cold-path context recovery before resuming an agent.
 *
 * ACP-backed providers that only support `session/load` can stream prior
 * conversation history back as fire-and-forget notifications that race with
 * the loadSession response, duplicating every assistant message and tool call
 * in the DB on resume. Rebuilding the prompt from DB-side context avoids that
 * replay race.
 *
 * A provider whose descriptor says `resumesWithoutReplay` has no such race: the
 * SDK integrations, and the ACP agents that support `session/resume`.
 */
export function shouldForceColdPathRecovery({
  thread,
  isRunning,
  provider,
}: ColdPathInput): boolean {
  if (!thread?.sessionId) return false;
  if (isRunning) return false;
  if (thread.contextRecoveryReason) return false;
  if (thread.mergedAt) return false;
  if (getProviderDescriptor(provider)?.capabilities.resumesWithoutReplay) return false;
  return true;
}
