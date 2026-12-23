/**
 * Who drives a thread's browser page. The user takes it by driving the page
 * (a click, a key, a scroll, a typed URL, in the panel or in the desktop app's
 * native view) and keeps it until they hand it back: an agent page action
 * waits (`user-has-control`) for as long as the user holds the page, so the
 * agent never types into a form the user is filling. A tab the user only
 * opened, without driving it, is not held: the agent may act on it at once.
 * While the user holds the page the agent cannot read it either
 * (`userHoldsPage`). The agent may ask the user to take the page
 * (`takeoverRequest`, for a login or a CAPTCHA); handing back answers it.
 * The agent's first tool result after a hand-back says how long the user had
 * the page and where it is now (`takeControlNotice`).
 */

import type { WSBrowserSessionInputData } from '@funny/shared';

import type { BrowserController, BrowserSession } from './session-record.js';

export type ControlEvent = 'user-drove' | 'hand-back' | 'agent-acts';

/**
 * Panel input that drives the page: a click, a key or a scroll. A mouse move
 * (hovering over the panel) or a resize does not.
 */
const INPUT_CONTROL_EVENTS: Partial<Record<WSBrowserSessionInputData['kind'], ControlEvent>> = {
  takeControl: 'user-drove',
  mouseDown: 'user-drove',
  keyDown: 'user-drove',
  paste: 'user-drove',
  wheel: 'user-drove',
  releaseControl: 'hand-back',
};

export function controlEventOf(kind: WSBrowserSessionInputData['kind']): ControlEvent | null {
  return INPUT_CONTROL_EVENTS[kind] ?? null;
}

type ControlState = Pick<
  BrowserSession,
  'controller' | 'userHeldSince' | 'returnedControl' | 'takeoverRequest'
>;

/**
 * The controller after `event`, or null when the agent must wait for the user.
 * Records on the session when the user took the page and, on hand-back, when
 * they returned it (for the agent's notice).
 */
export function controlAfter(
  s: ControlState,
  event: ControlEvent,
  now: number,
): BrowserController | null {
  if (event === 'user-drove') {
    if (!s.userHeldSince) s.userHeldSince = now;
    return 'user';
  }
  if (event === 'hand-back') {
    // Handing back (or dismissing without taking the page) answers the agent's request.
    s.takeoverRequest = null;
    if (s.userHeldSince) {
      // Held again before the agent read the last notice: one span for both.
      const from = s.returnedControl?.from ?? s.userHeldSince;
      s.returnedControl = { from, to: now };
      s.userHeldSince = 0;
    }
    return 'agent';
  }
  if (s.controller === 'agent' || !s.userHeldSince) return 'agent';
  return null;
}

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}

/**
 * The note the agent's first tool result after a hand-back starts with, taken
 * once: null while nothing was handed back or the user holds the page again.
 */
export function takeControlNotice(
  s: Pick<BrowserSession, 'userHeldSince' | 'returnedControl'>,
  url: string,
): string | null {
  const span = s.returnedControl;
  if (!span || s.userHeldSince) return null;
  s.returnedControl = null;
  const from = new Date(span.from).toISOString();
  const to = new Date(span.to).toISOString();
  return [
    `The user had the browser from ${from} to ${to} (${formatDuration(span.to - span.from)}) and handed it back to you.`,
    `The page is now ${url}. It may have changed while they had it: take a new browser_snapshot before you act on it.`,
  ].join(' ');
}

/**
 * The user holds the page (they drove it and did not hand it back). While they
 * do, the agent neither acts on it nor reads it, and a recording skips it, so
 * what they type (a password, a card) stays out of the conversation.
 */
/**
 * The agent waits for the user: they hold the page, or the agent asked them to
 * take it and they have not answered yet.
 */
function agentWaitsForUser(s: Pick<BrowserSession, 'userHeldSince' | 'takeoverRequest'>): boolean {
  return userHoldsPage(s) || s.takeoverRequest !== null;
}

export function userHoldsPage(s: Pick<BrowserSession, 'userHeldSince'>): boolean {
  return s.userHeldSince > 0;
}

const CONTROL_POLL_MS = 250;

/**
 * Resolve true once the agent may read the page again (the user no longer
 * holds it and answered any take-over request), false after `timeoutMs`.
 */
export async function agentMayReadWithin(
  s: Pick<BrowserSession, 'userHeldSince' | 'takeoverRequest'>,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (agentWaitsForUser(s)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, CONTROL_POLL_MS));
  }
  return true;
}
