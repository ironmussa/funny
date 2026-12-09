/**
 * Who drives a thread's browser page. Control follows whoever acts, without
 * asking: the user takes it by driving the page from the panel (a click, a key,
 * a scroll, a typed URL, Take over), and an agent page action takes it back,
 * unless the user drove the page within `USER_CONTROL_GRACE_MS` (the agent must
 * not type into a form the user is filling). Handing back is explicit, so the
 * agent may act at once.
 */

import type { WSBrowserSessionInputData } from '@funny/shared';

import type { BrowserController, BrowserSession } from './session-record.js';

/** How long after the user's last driving input an agent action still waits. */
export const USER_CONTROL_GRACE_MS = 8_000;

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

/**
 * The controller after `event`, or null when the agent must wait for the user.
 * Records the user's driving time on the session.
 */
export function controlAfter(
  s: Pick<BrowserSession, 'controller' | 'lastUserAction'>,
  event: ControlEvent,
  now: number,
): BrowserController | null {
  if (event === 'user-drove') {
    s.lastUserAction = now;
    return 'user';
  }
  if (event === 'hand-back') {
    s.lastUserAction = 0;
    return 'agent';
  }
  if (s.controller === 'agent') return 'agent';
  return now - s.lastUserAction < USER_CONTROL_GRACE_MS ? null : 'agent';
}
