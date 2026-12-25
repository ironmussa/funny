/**
 * The agent asks the user to take the browser page (one of the
 * `funny_browser` tools): a login, a password, a CAPTCHA, a payment.
 * The rule of who controls the page is `browser-session/control.ts`.
 */

import { z } from 'zod';

import { browserSessionManager } from '../browser-session-manager.js';
import type { Args } from './browser-tool-args.js';
import {
  requireSession,
  run,
  text,
  ToolFailure,
  type BrowserToolContext,
  type ToolResult,
} from './browser-tools.js';

const MAX_TAKEOVER_REASON = 200;

export const requestTakeoverArgs = {
  reason: z
    .string()
    .min(1)
    .describe(
      'What the user should do, shown in the browser panel (e.g. "Log in to GitHub", "Solve the CAPTCHA").',
    ),
};

/**
 * Ask the user to take the page for a step the agent must not or cannot do
 * (a login, a password, a CAPTCHA, a payment). The panel shows the reason
 * until the user hands the page back (or dismisses it).
 */
export function browserRequestTakeover(
  ctx: BrowserToolContext,
  args: Args<typeof requestTakeoverArgs>,
): ToolResult {
  return run('browser_request_takeover', ctx, async () => {
    const s = requireSession(ctx);
    const reason = args.reason.trim().slice(0, MAX_TAKEOVER_REASON);
    if (!reason) throw new ToolFailure('invalid-arguments', 'Say what the user should do.');
    browserSessionManager.requestTakeover(s, reason);
    return [
      text(
        `Asked the user in the browser panel: "${reason}". They take the page by clicking it and press "Hand back to agent" when done. Wait with browser_wait_for { control: true, timeoutMs: 60000 } (repeat while it times out); you cannot read the page while they have it.`,
      ),
    ];
  });
}
