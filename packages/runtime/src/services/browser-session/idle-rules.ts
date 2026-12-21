/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: domain
 *
 * When a thread-bound browser session closes on its own. Never while the
 * thread's agent runs. Once it stopped:
 * - the agent was the last to use it (the user has not acted on the page
 *   since): AGENT_DONE_TIMEOUT_MS after the agent stopped, panel or not. The
 *   agent finished with it, and a short grace lets a quick follow-up reuse it;
 * - no panel shows it: THREAD_IDLE_TIMEOUT_MS after its last use (an agent
 *   call, the user acting on the page, or the panel going away);
 * - a panel shows it: THREAD_WATCHED_IDLE_TIMEOUT_MS after the last agent call
 *   or user action on the page. An open panel alone does not count as use.
 */
import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { isAgentRunning } from '../agent-runner-control.js';
import { NS, type BrowserSession } from './session-record.js';

const AGENT_DONE_TIMEOUT_MS = 60_000;
const THREAD_IDLE_TIMEOUT_MS = 5 * 60_000;
const THREAD_WATCHED_IDLE_TIMEOUT_MS = 30 * 60_000;

/** Whether a thread's agent runs now. */
export function threadAgentRunning(threadId: string): boolean {
  try {
    return isAgentRunning(threadId);
  } catch {
    // No agent runner registered yet (startup, tests): nothing runs.
    return false;
  }
}

type IdleFields = Pick<
  BrowserSession,
  'panelAttached' | 'lastAgentActivity' | 'lastUserActivity' | 'lastHeartbeat' | 'agentRunSeenAt'
>;

/** The agent used the page after the user last acted on it. */
function agentUsedItLast(s: IdleFields): boolean {
  return s.lastAgentActivity > s.lastUserActivity;
}

/**
 * How long a thread-bound session whose agent stopped has been unused, when
 * that is past its limit; null while it stays open.
 */
function idlePastLimit(s: IdleFields, now: number): number | null {
  if (agentUsedItLast(s)) {
    const agentDone = Math.max(s.lastAgentActivity, s.agentRunSeenAt);
    return now - agentDone > AGENT_DONE_TIMEOUT_MS ? now - agentDone : null;
  }
  // Without a panel, the moment it went away counts as the last use.
  const lastUse = Math.max(
    s.lastAgentActivity,
    s.lastUserActivity,
    s.agentRunSeenAt,
    s.panelAttached ? 0 : s.lastHeartbeat,
  );
  const limit = s.panelAttached ? THREAD_WATCHED_IDLE_TIMEOUT_MS : THREAD_IDLE_TIMEOUT_MS;
  return now - lastUse > limit ? now - lastUse : null;
}

/**
 * Whether a thread-bound session must close as idle now. A running agent
 * keeps it and restarts its idle time: the agent may come back to its browser
 * at any moment, so the time counts from when it stops. Seeing it run is not
 * a use of the page, so a browser the user was last to use stays theirs.
 */
export function closesAsIdle(
  s: IdleFields & Pick<BrowserSession, 'sessionId' | 'threadId'>,
  now: number,
  agentRunning: (threadId: string) => boolean = threadAgentRunning,
): boolean {
  if (s.threadId && agentRunning(s.threadId)) {
    s.agentRunSeenAt = now;
    return false;
  }
  const idleMs = idlePastLimit(s, now);
  if (idleMs === null) return false;
  const agentDone = agentUsedItLast(s);
  log.info('Closing idle thread browser session', {
    namespace: NS,
    sessionId: s.sessionId,
    panelAttached: s.panelAttached,
    agentDone,
    idleMs,
  });
  metric('browser_session.idle_closed', 1, {
    unit: '1',
    type: 'sum',
    attributes: { panelAttached: String(s.panelAttached), agentDone: String(agentDone) },
  });
  return true;
}
