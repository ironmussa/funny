/**
 * Tells from a tool's result that the call was denied a permission, so its
 * thread waits for the user. No provider reports it as such: the words do.
 *
 * @domain subdomain: Agent Execution
 * @domain type: domain-service
 * @domain layer: domain
 */

import type { PermissionSubject } from './permission-card.js';
import { isReadOnlyThread } from './thread-context.js';

/**
 * The SDK's own messages and the ones of a hook that denies. Plain command
 * failures like ssh(1) "Permission denied" are not approval prompts.
 */
const DENIAL =
  /(?:requested permissions? to (?:use|edit)|is a sensitive file|hasn't been granted|hasn't granted|not in the allowed tools list|hook error:.*(?:approval|permission)|denied this tool|Blocked by hook)/i;

export const readsLikeDenial = (output: string): boolean => DENIAL.test(output);

/**
 * Whether a result that reads like a denial may be one: a command can print the
 * same words (a search of the source for them, say). A read-only agent never
 * asks, and Claude marks every denial as an error; the other providers do not,
 * so there only an explicit "no error" rules it out.
 */
export function mayBeDenial(
  thread: { provider?: string | null; readOnly?: number | boolean | null } | null | undefined,
  isError: boolean | undefined,
): boolean {
  if (isError === false) return false;
  if (!thread) return true;
  if (isReadOnlyThread(thread)) return false;
  return isError === true || thread.provider !== 'claude';
}

/** A denied call its thread waits on, until the user decides or the agent moves on. */
export interface DeniedCall extends PermissionSubject {
  toolUseId: string;
  /** The thread's tool calls (by tool_use id) already started when the denial was recorded. */
  startedCalls?: ReadonlySet<string>;
}

/**
 * Whether a result that is no denial ends the wait on `denied`. It does when it
 * belongs to the denied call itself, or to a call that started after the denial
 * was recorded: a retry, or the agent moving on with another tool. The result of
 * a call that had already started (one made in parallel with the denied one)
 * says nothing about what the agent did after the denial, so the wait stays.
 */
export function endsDenial(denied: DeniedCall, toolUseId: string): boolean {
  return toolUseId === denied.toolUseId || !denied.startedCalls?.has(toolUseId);
}
