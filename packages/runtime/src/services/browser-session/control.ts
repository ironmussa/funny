/**
 * Who drives a thread's browser page. The user takes it by driving the page
 * (a click, a key, a scroll, a typed URL, in the panel or in the desktop app's
 * native view) and keeps it until they hand it back: an agent page action
 * waits (`user-has-control`) for as long as the user holds the page, so the
 * agent never types into a form the user is filling. A tab the user only
 * opened, without driving it, is not held: the agent may act on it at once.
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
  wheel: 'user-drove',
  releaseControl: 'hand-back',
};

export function controlEventOf(kind: WSBrowserSessionInputData['kind']): ControlEvent | null {
  return INPUT_CONTROL_EVENTS[kind] ?? null;
}

type ControlState = Pick<BrowserSession, 'controller' | 'userHeldSince' | 'returnedControl'>;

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
