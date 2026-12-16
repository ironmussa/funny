/**
 * Tells the user's own input on an embedded tab apart from the agent's.
 *
 * The agent drives a tab through CDP `Input.*` commands (agent-browser via the
 * relay), and Electron reports those like real input: a CDP click fires
 * `before-mouse-event` and a CDP scroll `input-event` `mouseWheel`, exactly as
 * the user's would (checked on Electron 45). A CDP key does not fire
 * `before-input-event`, so a key is always the user's. Clicks and scrolls count
 * only when no agent `Input.*` command is in flight and none ended within
 * `settleMs`. Reports are throttled to one per `throttleMs`, since the funny UI
 * only needs to know that the user took the page.
 */

import type { CdpPayload, DebuggerLike } from '../relay/types.js';

export type UserInputKind = 'pointer' | 'key';

export interface UserInputGuard {
  /** Wrap a tab's CDP connection so its `Input.*` commands mark the agent as acting. */
  wrap(dbg: DebuggerLike): DebuggerLike;
  /** True when this input is the user's and should be reported now. */
  isUserInput(kind: UserInputKind): boolean;
}

export function createUserInputGuard(
  opts: { now?: () => number; settleMs?: number; throttleMs?: number } = {},
): UserInputGuard {
  const now = opts.now ?? Date.now;
  const settleMs = opts.settleMs ?? 400;
  const throttleMs = opts.throttleMs ?? 1_000;
  let inFlight = 0;
  let lastAgentInputEnd = -Infinity;
  let lastReport = -Infinity;

  const agentActing = () => inFlight > 0 || now() - lastAgentInputEnd < settleMs;

  return {
    wrap(dbg) {
      return {
        isAttached: () => dbg.isAttached(),
        attach: (protocolVersion) => dbg.attach(protocolVersion),
        on: (event, listener) => dbg.on(event, listener),
        sendCommand(method: string, params?: CdpPayload, sessionId?: string) {
          if (!method.startsWith('Input.')) return dbg.sendCommand(method, params, sessionId);
          inFlight += 1;
          return dbg.sendCommand(method, params, sessionId).finally(() => {
            inFlight -= 1;
            lastAgentInputEnd = now();
          });
        },
      };
    },
    isUserInput(kind) {
      if (kind === 'pointer' && agentActing()) return false;
      if (now() - lastReport < throttleMs) return false;
      lastReport = now();
      return true;
    },
  };
}
