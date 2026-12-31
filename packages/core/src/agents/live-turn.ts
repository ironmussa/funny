/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Redirecting the open turn of a live agent process (openspec
 * thread-message-steer): what the orchestrator says of that turn, and the
 * attempt to hand it a prompt.
 */

import { createDebugLogger } from '../debug.js';
import type { IAgentProcess } from './interfaces.js';

const dlog = createDebugLogger('orch');

/** The open turn of a thread's live process, for a message that would cut it. */
export interface LiveTurn {
  /** The effort its process was started with. */
  effort?: string;
  /** Its thinking must not be cut (`followUpNeverCutsTurn`). */
  neverCut: boolean;
}

/** Why a live turn was not steered. */
export type SteerRefusal = 'no-live-turn' | 'thinking' | 'unsupported';

/** A live process that can cancel its turn and queue a new prompt on the same session. */
export function canSteer(
  process: IAgentProcess,
): process is IAgentProcess & Required<Pick<IAgentProcess, 'steerPrompt'>> {
  return typeof process.steerPrompt === 'function';
}

/** Hand `prompt` to the running turn. False when the process did not take it: nothing was sent. */
export async function trySteer(
  threadId: string,
  process: IAgentProcess,
  prompt: string,
): Promise<boolean> {
  if (!canSteer(process)) return false;
  try {
    await process.steerPrompt(prompt);
    return true;
  } catch (e) {
    dlog.warn('The live turn could not be steered', {
      threadId,
      error: String(e).slice(0, 200),
    });
    return false;
  }
}
