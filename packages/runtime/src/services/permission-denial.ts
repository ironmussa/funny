/**
 * Tells from a tool's result that the call was denied a permission, so its
 * thread waits for the user. No provider reports it as such: the words do.
 *
 * @domain subdomain: Agent Execution
 * @domain type: domain-service
 * @domain layer: domain
 */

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
