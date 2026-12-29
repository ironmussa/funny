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
import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import { db } from '../../db/index.js';
import { activities, user } from '../../db/schema.js';
import { projectRole } from '../../lib/server-authorizer.js';
import { decideProjectAccess } from '../../middleware/project-access.js';
import { createServerActivities } from '../activities/server-activities.js';
import { loadThreadRow, ownerToolAccess, processFactoryEngine } from '../factory/engine/index.js';
import { createFactoryRunsRepository, createFindingsRepository } from '../factory/runs/index.js';
import { createFactorySettingsService, projectFactoryLabels } from '../factory/settings/index.js';
import { sandboxThreadOfRunner } from '../runner-scope.js';
import { lineHasSteerShare } from '../thread-lineage.js';
import {
  createAgentIssues,
  ISSUE_TOOL_WORDS,
  type AgentIssues,
  type FindingClaimOutcome,
  type FindingIssues,
  type IssueToolError,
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

export async function ownerName(userId: string): Promise<string> {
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

const storage = (error: { message: string }): IssueToolError => ({
  kind: 'storage',
  message: error.message,
});
const FINDING_NOT_FOUND: IssueToolError = { kind: 'not-found', message: 'Finding not found.' };

/** Claims through the findings store, after checking the finding is the owner's factory's. */
function findingIssues(): FindingIssues {
  const findings = createFindingsRepository();
  const runs = createFactoryRunsRepository();
  const settings = createFactorySettingsService();
  return {
    claim(userId, projectId, findingId): ResultAsync<FindingClaimOutcome, IssueToolError> {
      return settings
        .factoryId(userId, projectId)
        .mapErr(storage)
        .andThen((factoryId) =>
          findings
            .get(findingId)
            .mapErr(storage)
            .andThen((stored) =>
              stored && factoryId && stored.factoryId === factoryId
                ? okAsync(stored)
                : errAsync<never, IssueToolError>(FINDING_NOT_FOUND),
            ),
        )
        .andThen((stored) =>
          findings
            .claim(stored.id)
            .mapErr(storage)
            .andThen((claim): ResultAsync<FindingClaimOutcome, IssueToolError> => {
              if (claim.kind === 'lost') {
                const now = claim.finding ?? stored;
                return okAsync({ kind: 'taken', issueNumber: now.issueNumber, state: now.state });
              }
              return runs
                .get(stored.runId)
                .mapErr(storage)
                .map((run) => ({
                  kind: 'won' as const,
                  finding: {
                    id: stored.id,
                    kind: stored.kind,
                    run: {
                      id: stored.runId,
                      issueNumber: run?.issueNumber ?? null,
                      prUrl: run?.prUrl ?? null,
                    },
                  },
                }));
            }),
        );
    },
    settle: (findingId, issueNumber) => findings.settle(findingId, issueNumber).mapErr(storage),
    release: (findingId) => findings.release(findingId).mapErr(storage),
  };
}

let live: AgentIssues | null = null;

/** The issue tools as the data channel's handlers call them. */
export function agentIssues(): AgentIssues {
  if (live) return live;
  const { recordServerActivity } = createServerActivities();
  live = createAgentIssues({
    loadThread: loadThreadRow,
    hasSteerShare: lineHasSteerShare,
    sandboxThreadOfRunner,
    access: (thread, writes, facts) => ownerToolAccess(thread, writes, facts, ISSUE_TOOL_WORDS),
    canSteer: async (userId, projectId) =>
      (await decideProjectAccess(projectRole, 'steer', projectId, userId)) === null,
    host: () => processFactoryEngine.github(),
    ownerFactory,
    projectFactoryLabels,
    ownerName,
    recentWrites,
    findings: findingIssues(),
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
