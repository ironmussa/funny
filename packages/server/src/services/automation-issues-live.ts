/**
 * The production wiring of `automation-issues.ts`: the factory's host, and the
 * owner's name and activities as the issue tools use them.
 *
 * @domain subdomain: Automation
 * @domain type: factory
 * @domain layer: infrastructure
 */

import { recordServerActivity } from './activities/server-activities.js';
import { ownerName } from './agent-issues/agent-issues-live.js';
import type { AutomationIssuesDeps } from './automation-issues.js';
import { processFactoryEngine } from './factory/engine/index.js';
import { mayStartWork } from './work-access.js';

export const liveIssueDeps: AutomationIssuesDeps = {
  host: () => processFactoryEngine.github(),
  mayWork: mayStartWork,
  ownerName,
  record: ({ error, ...write }) =>
    recordServerActivity(
      { ...write, origin: 'implicit' },
      error === undefined ? { ok: true } : { ok: false, error },
    ),
};
