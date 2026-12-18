/**
 * @domain subdomain: Agent Issues
 * @domain subdomain-type: supporting
 * @domain type: factory
 * @domain layer: infrastructure
 *
 * The production wiring of the issue tools: the factory tools' thread facts
 * and access rule, the factory watcher's host, the owner's factory settings
 * and runs, and the owner's activities (where the bounds are counted).
 */
import { and, asc, eq, gte, inArray } from 'drizzle-orm';

import { db } from '../../db/index.js';
import { activities, user } from '../../db/schema.js';
import { projectRole } from '../../lib/server-authorizer.js';
import { decideProjectAccess } from '../../middleware/project-access.js';
import { createServerActivities } from '../activities/server-activities.js';
import {
  loadThreadRow,
  ownerToolAccess,
  processFactoryEngine,
  threadHasSteerShare,
} from '../factory/engine/index.js';
import { createFactoryRunsRepository } from '../factory/runs/index.js';
import { createFactorySettingsService } from '../factory/settings/index.js';
import { sandboxThreadOfRunner } from '../runner-scope.js';
import {
  createAgentIssues,
  ISSUE_TOOL_WORDS,
  type AgentIssues,
  type IssueWriteKind,
  type OwnerFactory,
} from './agent-issues.js';

const WRITE_KINDS: IssueWriteKind[] = [
  'agent.issue_create',
  'agent.issue_comment',
  'agent.issue_update',
];

async function ownerFactory(userId: string, projectId: string): Promise<OwnerFactory | null> {
  const settings = await createFactorySettingsService().get(userId, projectId);
  if (settings.isErr()) throw new Error(settings.error.message);
  const view = settings.value;
  if (!view) return null;
  const factoryId = await createFactorySettingsService().factoryId(userId, projectId);
  if (factoryId.isErr()) throw new Error(factoryId.error.message);
  if (!factoryId.value) return null;
  const runs = await createFactoryRunsRepository().list(factoryId.value);
  if (runs.isErr()) throw new Error(runs.error.message);
  return {
    readyLabel: view.label,
    laneLabelPrefix: view.laneLabelPrefix,
    runs: runs.value
      .filter((run): run is typeof run & { issueNumber: number } => run.issueNumber !== null)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((run) => ({ id: run.id, issueNumber: run.issueNumber, state: run.state })),
  };
}

async function ownerName(userId: string): Promise<string> {
  const [row] = await db
    .select({ name: user.name, username: user.username })
    .from(user)
    .where(eq(user.id, userId));
  return row?.name || row?.username || 'its owner';
}

async function recentWrites(threadId: string, since: string) {
  const rows = await db
    .select({ kind: activities.kind, at: activities.startedAt })
    .from(activities)
    .where(
      and(
        eq(activities.threadId, threadId),
        inArray(activities.kind, WRITE_KINDS),
        gte(activities.startedAt, since),
      ),
    )
    .orderBy(asc(activities.startedAt));
  return rows.filter((row): row is { kind: IssueWriteKind; at: string } =>
    WRITE_KINDS.some((kind) => kind === row.kind),
  );
}

let live: AgentIssues | null = null;

/** The issue tools as the data channel's handlers call them. */
export function agentIssues(): AgentIssues {
  if (live) return live;
  const { recordServerActivity } = createServerActivities();
  live = createAgentIssues({
    loadThread: loadThreadRow,
    hasSteerShare: threadHasSteerShare,
    sandboxThreadOfRunner,
    access: (thread, writes, facts) => ownerToolAccess(thread, writes, facts, ISSUE_TOOL_WORDS),
    canSteer: async (userId, projectId) =>
      (await decideProjectAccess(projectRole, 'steer', projectId, userId)) === null,
    host: () => processFactoryEngine.github(),
    ownerFactory,
    ownerName,
    recentWrites,
    record: (write) =>
      recordServerActivity(
        {
          kind: write.kind,
          userId: write.userId,
          projectId: write.projectId,
          threadId: write.threadId,
          title: write.title,
          input: write.input,
          origin: 'implicit',
        },
        write.error === undefined ? { ok: true } : { ok: false, error: write.error },
      ),
  });
  return live;
}
