/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * A run's findings (openspec project-orchestrator-tools, D8 and D10): the
 * thread implementing a run reports what it noticed outside its ticket, and a
 * member on the board or an agent that may control the run dismisses one.
 * Every decision comes from stored rows: the run is the one whose implementing
 * threads include the asking thread, never one the agent names.
 */
import {
  reportFindingSchema,
  type FactoryRunFinding,
  type ReportFindingInput,
} from '@funny/shared/contracts/factory-findings';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { audit } from '../../../lib/audit.js';
import { log } from '../../../lib/logger.js';
import { projectRole } from '../../../lib/server-authorizer.js';
import { decideProjectAccess } from '../../../middleware/project-access.js';
import { sandboxThreadOfRunner } from '../../runner-scope.js';
import {
  createFactoryRunsRepository,
  createFindingsRepository,
  publicFinding,
  type FactoryRunView,
  type FindingRecord,
  type FindingsRepository,
} from '../runs/index.js';
import { createFactorySettingsService } from '../settings/index.js';
import {
  factoryToolAccess,
  loadThreadRow,
  threadHasSteerShare,
  type FactoryToolRequest,
  type ToolThread,
} from './factory-agent-tools.js';

export type FindingToolError = {
  kind: 'refused' | 'not-found' | 'conflict' | 'storage';
  message: string;
};

const refused = (message: string): FindingToolError => ({ kind: 'refused', message });
const storage = (error: { message: string }): FindingToolError => ({
  kind: 'storage',
  message: error.message,
});
const NOT_FOUND: FindingToolError = { kind: 'not-found', message: 'Finding not found.' };

/**
 * Why a report from this thread is refused, or null when it is allowed: only
 * the thread the factory started to implement `run`, from its owner's runner or
 * its own sandbox. A role thread (triage, review) is read-only and is not
 * among the run's implementing threads.
 */
export function findingReportAccess(
  thread: ToolThread | null,
  run: Pick<FactoryRunView, 'id' | 'threadIds'> | null,
  facts: { runnerOwnerId: string; sandboxThread: string | null },
): string | null {
  if (!thread) return 'Thread not found.';
  const fromOwnSandbox = facts.sandboxThread === thread.id;
  if (facts.sandboxThread !== null && !fromOwnSandbox) return 'Thread not found.';
  if (!fromOwnSandbox && thread.userId !== facts.runnerOwnerId) return 'Thread not found.';
  if (
    thread.source !== 'factory' ||
    thread.readOnly ||
    !run ||
    !run.threadIds.includes(thread.id)
  ) {
    return 'Only the thread implementing a factory run reports findings.';
  }
  return null;
}

export interface FindingToolsDeps {
  loadThread: (threadId: string) => Promise<ToolThread | null>;
  hasSteerShare: (threadId: string) => Promise<boolean>;
  sandboxThreadOfRunner: (runnerId: string) => Promise<string | null>;
  canSteer: (userId: string, projectId: string) => Promise<boolean>;
  factoryId: (userId: string, projectId: string) => ResultAsync<string | null, { message: string }>;
  runs: {
    byImplementingThread: (
      threadId: string,
    ) => ResultAsync<FactoryRunView | null, { message: string }>;
  };
  findings: FindingsRepository;
}

const fromPromise = <T>(work: Promise<T>): ResultAsync<T, FindingToolError> =>
  ResultAsync.fromPromise(work, (error) =>
    storage(error instanceof Error ? error : new Error(String(error))),
  );

export function createFindingTools(deps: FindingToolsDeps) {
  /** The finding, when it belongs to the owner's factory in the project. */
  const ownFinding = (
    userId: string,
    projectId: string,
    findingId: string,
  ): ResultAsync<FindingRecord, FindingToolError> =>
    deps
      .factoryId(userId, projectId)
      .mapErr(storage)
      .andThen((factoryId) =>
        deps.findings
          .get(findingId)
          .mapErr(storage)
          .andThen((finding) =>
            finding && factoryId && finding.factoryId === factoryId
              ? okAsync(finding)
              : errAsync<FindingRecord, FindingToolError>(NOT_FOUND),
          ),
      );

  /** `open` → `dismissed`; a finding that is no longer open is a conflict. */
  const dismissOwn = (
    finding: FindingRecord,
    reason: string,
    by: string,
  ): ResultAsync<FactoryRunFinding, FindingToolError> =>
    deps.findings
      .dismiss(finding.id, reason, by)
      .mapErr(storage)
      .andThen((done) =>
        done
          ? deps.findings
              .get(finding.id)
              .mapErr(storage)
              .map((stored) => publicFinding(stored ?? finding))
          : errAsync<FactoryRunFinding, FindingToolError>({
              kind: 'conflict',
              message:
                finding.state === 'issue_opened'
                  ? `This finding already became issue #${finding.issueNumber ?? '?'}.`
                  : 'This finding is no longer open.',
            }),
      );

  return {
    /** The implementing thread reports a finding of its own run. */
    report(
      request: FactoryToolRequest,
      // Checked here, with an answer the agent reads: the kind is any text on the wire.
      input: Omit<ReportFindingInput, 'kind'> & { kind: string },
    ): ResultAsync<FactoryRunFinding, FindingToolError> {
      const parsed = reportFindingSchema.safeParse(input);
      if (!parsed.success) {
        return errAsync(
          refused(
            `The finding is not valid: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`,
          ),
        );
      }
      return fromPromise(
        Promise.all([
          deps.loadThread(request.threadId),
          deps.sandboxThreadOfRunner(request.runnerId),
        ]),
      )
        .andThen(([thread, sandboxThread]) =>
          deps.runs
            .byImplementingThread(request.threadId)
            .mapErr(storage)
            .andThen((run) => {
              const reason = findingReportAccess(thread, run, {
                runnerOwnerId: request.runnerOwnerId,
                sandboxThread,
              });
              if (reason || !run) {
                return errAsync<FactoryRunView, FindingToolError>(refused(reason ?? 'No run.'));
              }
              return okAsync(run);
            }),
        )
        .andThen((run) =>
          deps.findings
            .report({
              runId: run.id,
              factoryId: run.factoryId,
              threadId: request.threadId,
              ...parsed.data,
            })
            .mapErr((error) => (error.kind === 'limit' ? refused(error.message) : storage(error))),
        )
        .map((finding) => {
          log.info('Factory run finding reported', {
            namespace: 'factory',
            runId: finding.runId,
            findingId: finding.id,
            kind: finding.kind,
          });
          return publicFinding(finding);
        });
    },

    /** An agent that may control the owner's runs dismisses a finding. */
    dismissByAgent(
      request: FactoryToolRequest,
      findingId: string,
      reason: string,
    ): ResultAsync<FactoryRunFinding, FindingToolError> {
      return fromPromise(
        Promise.all([
          deps.loadThread(request.threadId),
          deps.sandboxThreadOfRunner(request.runnerId),
          deps.hasSteerShare(request.threadId),
        ]),
      )
        .andThen(([thread, boundThread, steerShared]) => {
          // A dismissal is a control: refused where a stop would be.
          const denied = factoryToolAccess(thread, 'stop', {
            runnerOwnerId: request.runnerOwnerId,
            sandboxRunner: boundThread !== null,
            steerShared,
          });
          if (denied || !thread?.projectId) {
            audit({
              action: 'factory.agent_tool_refused',
              actorId: request.runnerOwnerId,
              detail: `Finding dismissal refused: ${denied ?? 'no project'}`,
              meta: {
                threadId: request.threadId,
                runnerId: request.runnerId,
                tool: 'dismiss-finding',
              },
            });
            return errAsync<{ userId: string; projectId: string }, FindingToolError>(
              refused(denied ?? 'The factory tools need a thread in a project.'),
            );
          }
          return okAsync({ userId: thread.userId, projectId: thread.projectId });
        })
        .andThen(({ userId, projectId }) =>
          fromPromise(deps.canSteer(userId, projectId)).andThen((can) =>
            can
              ? ownFinding(userId, projectId, findingId)
              : errAsync<FindingRecord, FindingToolError>(
                  refused(
                    "The thread's owner no longer has contributor access to this project, so its factory cannot be controlled.",
                  ),
                ),
          ),
        )
        .andThen((finding) => dismissOwn(finding, reason, `thread:${request.threadId}`));
    },

    /** A member on the board dismisses a finding of their own factory. */
    dismissByMember(
      userId: string,
      projectId: string,
      findingId: string,
      reason: string,
    ): ResultAsync<FactoryRunFinding, FindingToolError> {
      return ownFinding(userId, projectId, findingId).andThen((finding) =>
        dismissOwn(finding, reason, userId),
      );
    },
  };
}

export type FindingTools = ReturnType<typeof createFindingTools>;

let live: FindingTools | null = null;

/** The production wiring: the factory tools' thread facts, settings, runs and findings. */
export function liveFindingTools(): FindingTools {
  if (live) return live;
  const settings = createFactorySettingsService();
  live = createFindingTools({
    loadThread: loadThreadRow,
    hasSteerShare: threadHasSteerShare,
    sandboxThreadOfRunner,
    canSteer: async (userId, projectId) =>
      (await decideProjectAccess(projectRole, 'steer', projectId, userId)) === null,
    factoryId: (userId, projectId) => settings.factoryId(userId, projectId),
    runs: createFactoryRunsRepository(),
    findings: createFindingsRepository(),
  });
  return live;
}
