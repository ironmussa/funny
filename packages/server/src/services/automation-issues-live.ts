/**
 * The production wiring of `automation-issues.ts`: the factory's host, and the
 * owner's name and activities as the issue tools use them.
 *
 * @domain subdomain: Automation
 * @domain type: factory
 * @domain layer: infrastructure
 */

import { err } from 'neverthrow';

import { recordServerActivity } from './activities/server-activities.js';
import { ownerName } from './agent-issues/agent-issues-live.js';
import type { AutomationIssuesDeps } from './automation-issues.js';
import { processFactoryEngine } from './factory/engine/index.js';
import type { RunnerPorts } from './runner-thread-launcher.js';
import { postThreadFollowUp } from './thread-follow-ups.js';
import { sandboxWaker } from './thread-sandboxes/sandbox-lifecycle.js';
import { mayStartWork } from './work-access.js';

let ports: RunnerPorts | null = null;

/** Give the automations' follow-ups the server's runner transport, at start. */
export function setIssueRunnerPorts(runnerPorts: RunnerPorts): void {
  ports = runnerPorts;
}

export const liveIssueDeps: AutomationIssuesDeps = {
  host: () => processFactoryEngine.github(),
  mayWork: mayStartWork,
  ownerName,
  askAgent: async (userId, threadId, content) => {
    if (!ports) return err('no runner is connected');
    const sent = await postThreadFollowUp(ports, userId, threadId, { content }, sandboxWaker());
    return sent.mapErr(({ message }) => message);
  },
  record: ({ error, ...write }) =>
    recordServerActivity(
      { ...write, origin: 'implicit' },
      error === undefined ? { ok: true } : { ok: false, error },
    ),
};
