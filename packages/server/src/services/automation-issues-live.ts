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
import { runRunnerPorts } from './automation-runner-ports.js';
import { processFactoryEngine } from './factory/engine/index.js';
import { postThreadFollowUp } from './thread-follow-ups.js';
import { sandboxWaker } from './thread-sandboxes/sandbox-lifecycle.js';
import { mayStartWork } from './work-access.js';

export const liveIssueDeps: AutomationIssuesDeps = {
  host: () => processFactoryEngine.github(),
  mayWork: mayStartWork,
  ownerName,
  askAgent: async (userId, threadId, content) => {
    const ports = runRunnerPorts();
    if (!ports) return err('no runner is connected');
    const sent = await postThreadFollowUp(ports, userId, threadId, { content }, sandboxWaker());
    return sent.mapErr(({ message }) => message);
  },
  recordClose: ({ id, name, userId, projectId }, issueNumber) =>
    recordServerActivity(
      {
        kind: 'automation.close_parent',
        userId,
        projectId,
        title: `Closed issue #${issueNumber} of the automation "${name.slice(0, 80)}": its sub-issues are closed`,
        input: { automationId: id, issueNumber },
        origin: 'system',
      },
      { ok: true },
    ),
  record: ({ error, ...write }) =>
    recordServerActivity(
      { ...write, origin: 'implicit' },
      error === undefined ? { ok: true } : { ok: false, error },
    ),
};
