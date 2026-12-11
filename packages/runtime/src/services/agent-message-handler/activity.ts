/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: handler
 * @domain layer: application
 * @domain emits: agent:activity
 */

import type { CLIActivityMessage } from '@funny/core/agents';

import { log } from '../../lib/logger.js';
import type { MessageHandlerContext } from './context.js';

/**
 * What the agent is producing now: forwarded to the browser as is, never
 * stored (`agent:activity` is transient on the runner's event stream too). An
 * API retry is also logged, since it explains a turn that seems stuck.
 */
export async function handleActivity(
  ctx: MessageHandlerContext,
  threadId: string,
  msg: CLIActivityMessage,
): Promise<void> {
  const { activity } = msg;
  if (activity.phase === 'retrying') {
    log.warn('Provider API request failed, retrying', {
      namespace: 'agent',
      threadId,
      attempt: activity.attempt,
      maxRetries: activity.maxRetries,
      retryDelayMs: activity.retryDelayMs,
      errorStatus: activity.errorStatus,
    });
  }
  await ctx.emitWS(threadId, 'agent:activity', activity);
}
