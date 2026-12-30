import {
  factoryBlockersInput,
  factoryConfirmFlowSetupInput,
  factoryFlowInput,
  factoryFlowSetupInput,
  factoryApprovalRequestInput,
  factoryApproveMergeInput,
  factoryApproveSpecInput,
  factoryHoldRunInput,
  factoryLaneInput,
  factoryChangeKindInput,
  factoryLintCleanupInput,
  factoryProjectInput,
  factoryRetryRunInput,
  factoryRunInput,
  factorySetupIdInput,
  factoryTriggerInput,
  runFactoryFlowInput,
  saveFactorySettingsInput,
  saveFactoryTriggerInput,
  submitFactoryIssuesInput,
} from '@funny/shared/contracts/factory';
import {
  benchmarkResultsInput,
  cancelBenchmarkRunInput,
  startBenchmarkSuiteInput,
} from '@funny/shared/contracts/factory-benchmarks';
import { dropFactoryOverrideInput } from '@funny/shared/contracts/factory-definition';
import {
  dismissFindingSchema,
  factoryFindingsInput,
} from '@funny/shared/contracts/factory-findings';
import { answerFactoryGateInput } from '@funny/shared/contracts/factory-gates';
import { setFactoryLaneBranchesInput } from '@funny/shared/contracts/factory-lane-branches';
import {
  factoryOutcomeSeriesInputSchema,
  factoryOutcomesInputSchema,
  outcomesSelectionOf,
} from '@funny/shared/contracts/factory-outcomes';
import {
  FactoryRunsMemory,
  factoryRunsSinceInput,
} from '@funny/shared/contracts/factory-runs-version';

import { unwrap } from '../failure.js';
import { projectProcedure, protectedProcedure, router } from '../trpc.js';

const SAVE_FORBIDDEN = 'Running an issue factory needs contributor access to the project';
const CONTROL_FORBIDDEN = 'Controlling factory runs needs contributor access to the project';
const SEND_FORBIDDEN = 'Sending issues to a factory needs contributor access to the project';
const TRIGGER_FORBIDDEN = 'Changing a factory trigger needs contributor access to the project';
const RUN_FORBIDDEN = 'Starting a factory flow needs contributor access to the project';

/** What each reader's last run lists held, to answer the next poll with what changed. */
const runsMemory = new FactoryRunsMemory();

// The caller's own issue factory for a project (change issue-factory). Saving
// needs `steer`, the capability of starting threads: the factory starts them
// in the caller's name.
export const factoryRouter = router({
  settings: projectProcedure('view')
    .input(factoryProjectInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.settings(ctx.userId, input.projectId)),
    ),
  save: projectProcedure('steer', SAVE_FORBIDDEN)
    .input(saveFactorySettingsInput)
    .mutation(async ({ ctx, input: { projectId, ...data } }) =>
      unwrap(await ctx.ports.factory.save(ctx.userId, projectId, data)),
    ),
  dropOverride: projectProcedure('steer', SAVE_FORBIDDEN)
    .input(dropFactoryOverrideInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.dropOverride(ctx.userId, input.projectId, input.field)),
    ),
  runs: projectProcedure('view')
    .input(factoryProjectInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.runs(ctx.userId, input.projectId)),
    ),
  // The same list, answered with only what changed since the caller's
  // `version` (the board's poll; `runs` stays for clients that predate it).
  runsSince: projectProcedure('view')
    .input(factoryRunsSinceInput)
    .query(async ({ ctx, input }) =>
      runsMemory.answer(
        `${ctx.userId} ${input.projectId}`,
        unwrap(await ctx.ports.factory.runs(ctx.userId, input.projectId)),
        input,
      ),
    ),
  outcomes: projectProcedure('view')
    .input(factoryOutcomesInputSchema)
    .query(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.factory.outcomes(ctx.userId, input.projectId, outcomesSelectionOf(input)),
      ),
    ),
  outcomeSeries: projectProcedure('view')
    .input(factoryOutcomeSeriesInputSchema)
    .query(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.factory.outcomeSeries(
          ctx.userId,
          input.projectId,
          input.period,
          input.count,
        ),
      ),
    ),
  gates: projectProcedure('view')
    .input(factoryRunInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.gates(ctx.userId, input.projectId, input.runId)),
    ),
  // Browser-only: no factory MCP tool reaches `answerGate` (same rule as merge approval).
  answerGate: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(answerFactoryGateInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.answerGate(ctx.userId, input)),
    ),
  // What the run's implementing agent noticed outside its ticket (openspec
  // project-orchestrator-tools). Dismissing one changes no run.
  findings: projectProcedure('view')
    .input(factoryFindingsInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.findings(ctx.userId, input.projectId, input.runId)),
    ),
  dismissFinding: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(dismissFindingSchema)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.dismissFinding(ctx.userId, input)),
    ),
  listBenchmarkRuns: projectProcedure('view')
    .input(factoryProjectInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.listBenchmarkRuns(ctx.userId, input.projectId)),
    ),
  startBenchmark: projectProcedure('manage', CONTROL_FORBIDDEN)
    .input(startBenchmarkSuiteInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.startBenchmark(ctx.userId, input)),
    ),
  cancelBenchmark: projectProcedure('manage', CONTROL_FORBIDDEN)
    .input(cancelBenchmarkRunInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.cancelBenchmark(ctx.userId, input)),
    ),
  benchmarkResults: projectProcedure('view')
    .input(benchmarkResultsInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.benchmarkResults(ctx.userId, input)),
    ),
  // The caller's own runs across projects (thread lists show their threads as
  // busy). Scoped by factory owner, so it needs no project capability.
  activeRuns: protectedProcedure.query(async ({ ctx }) =>
    unwrap(await ctx.ports.factory.activeRuns(ctx.userId)),
  ),
  // The factory view: the caller's own runs across projects, queued ones too.
  // Scoped by factory owner, like `activeRuns`.
  queueRuns: protectedProcedure.query(async ({ ctx }) =>
    unwrap(await ctx.ports.factory.queueRuns(ctx.userId)),
  ),
  // Full details for a single run (review criteria, findings, proof output)
  // loaded on demand when a run is opened from the board.
  run: projectProcedure('view')
    .input(factoryRunInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.run(ctx.userId, input.projectId, input.runId)),
    ),
  // The factory view's lane filter: the lanes of the caller's own factories,
  // with or without runs on screen. Scoped by factory owner, like `queueRuns`.
  queueLanes: protectedProcedure.query(async ({ ctx }) =>
    unwrap(await ctx.ports.factory.queueLanes(ctx.userId)),
  ),
  // Stopping or retrying acts on the caller's own factory, which runs in their
  // name: the same `steer` as saving it.
  stopRun: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryRunInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.stopRun(ctx.userId, input.projectId, input.runId)),
    ),
  retryRun: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryRetryRunInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.factory.retryRun(ctx.userId, input.projectId, input.runId, {
          discardUnsaved: input.discardUnsaved ?? false,
        }),
      ),
    ),
  // Splitting a run parked as too large opens its parts as issues in the
  // caller's name and queues them: the same `steer` as retrying it.
  splitRun: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryRunInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.splitRun(ctx.userId, input.projectId, input.runId)),
    ),
  // A member's approval of a high-risk change the factory held: the factory
  // then merges that commit in their name, like everything else it does.
  approveMerge: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryApproveMergeInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.factory.approveMerge(
          ctx.userId,
          input.projectId,
          input.runId,
          input.expectedSha,
        ),
      ),
    ),
  // A member agrees with the agent that the issue needs no change.
  markRunDone: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryRunInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.markRunDone(ctx.userId, input.projectId, input.runId)),
    ),
  // A member puts a run on hold until something outside it changes, and
  // releases it later: the same `steer` as retrying it.
  holdRun: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryHoldRunInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.factory.holdRun(ctx.userId, input.projectId, input.runId, input.reason),
      ),
    ),
  // A member approves a spec draft from the browser (openspec factory-spec-stage).
  // No factory MCP tool and nothing on the runner's data channel reaches it:
  // an agent can only ask, through an approval request of kind `spec`.
  approveSpec: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryApproveSpecInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.factory.approveSpec(
          ctx.userId,
          input.projectId,
          input.runId,
          input.revision,
        ),
      ),
    ),
  reopenSpec: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryRunInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.reopenSpec(ctx.userId, input.projectId, input.runId)),
    ),
  releaseRun: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryRunInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.releaseRun(ctx.userId, input.projectId, input.runId)),
    ),
  // A member closes the pull request a replaced run left open. The server
  // decides again that the run was replaced; the board only offers it.
  closeReplacedPr: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryRunInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.closeReplacedPr(ctx.userId, input.projectId, input.runId)),
    ),
  // A member's statement that a run only clears lint warnings: its size then
  // does not hold it. Like an approval, it comes from a member's session only.
  setLintCleanup: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryLintCleanupInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.factory.setLintCleanup(
          ctx.userId,
          input.projectId,
          input.runId,
          input.lintCleanup,
        ),
      ),
    ),
  // What kind of change a run is (openspec factory-change-kinds, D5). A
  // member's session only: no agent tool offers it.
  setChangeKind: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryChangeKindInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.factory.setChangeKind(ctx.userId, input.projectId, input.runId, input.kind),
      ),
    ),
  // What agents asked the caller to approve (openspec factory-agent-tools). A
  // request is answered by approving the run with `approveMerge`, or declined
  // here; there is no procedure that approves a request.
  approvalRequests: projectProcedure('view')
    .input(factoryProjectInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.approvalRequests(ctx.userId, input.projectId)),
    ),
  declineApprovalRequest: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryApprovalRequestInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.factory.declineApprovalRequest(
          ctx.userId,
          input.projectId,
          input.requestId,
        ),
      ),
    ),
  // The queue (change factory-manual-queue). Sending starts threads in the
  // caller's name, like saving: `steer`. A waiting issue is cancelled with
  // `stopRun`.
  submitIssues: projectProcedure('steer', SEND_FORBIDDEN)
    .input(submitFactoryIssuesInput)
    .mutation(async ({ ctx, input: { projectId, ...data } }) =>
      unwrap(await ctx.ports.factory.submitIssues(ctx.userId, projectId, data)),
    ),
  flows: projectProcedure('view')
    .input(factoryProjectInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.flows(ctx.userId, input.projectId)),
    ),
  flowDefinition: projectProcedure('view')
    .input(factoryFlowInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.flowDefinition(ctx.userId, input.projectId, input.flowName)),
    ),
  // How the repository merges through the merge queue (openspec factory-integration D12).
  readiness: projectProcedure('view')
    .input(factoryProjectInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.readiness(ctx.userId, input.projectId)),
    ),
  // Open the issue that adds CI on the queue's branches, run by the caller's factory (D12).
  proposeQueueCi: projectProcedure('steer', SEND_FORBIDDEN)
    .input(factoryProjectInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.proposeQueueCi(ctx.userId, input.projectId)),
    ),
  validateFlow: projectProcedure('view')
    .input(factoryFlowInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.validateFlow(ctx.userId, input.projectId, input.flowName)),
    ),
  blockers: projectProcedure('view')
    .input(factoryBlockersInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.blockers(ctx.userId, input.projectId, input.issueNumbers)),
    ),
  clearQueue: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryProjectInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.clearQueue(ctx.userId, input.projectId)),
    ),
  stopAll: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryProjectInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.stopAll(ctx.userId, input.projectId)),
    ),
  // Triggers (change flow-triggers). A trigger starts threads in the caller's
  // name at each occurrence, like sending an issue: `steer`.
  triggers: projectProcedure('view')
    .input(factoryProjectInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.triggers(ctx.userId, input.projectId)),
    ),
  saveTrigger: projectProcedure('steer', TRIGGER_FORBIDDEN)
    .input(saveFactoryTriggerInput)
    .mutation(async ({ ctx, input: { projectId, ...data } }) =>
      unwrap(await ctx.ports.factory.saveTrigger(ctx.userId, projectId, data)),
    ),
  removeTrigger: projectProcedure('steer', TRIGGER_FORBIDDEN)
    .input(factoryTriggerInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.removeTrigger(ctx.userId, input.projectId, input.triggerId)),
    ),
  issuelessFlow: projectProcedure('view')
    .input(factoryFlowInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.issuelessFlow(ctx.userId, input.projectId, input.flowName)),
    ),
  runFlow: projectProcedure('steer', RUN_FORBIDDEN)
    .input(runFactoryFlowInput)
    .mutation(async ({ ctx, input: { projectId, ...data } }) =>
      unwrap(await ctx.ports.factory.runFlow(ctx.userId, projectId, data)),
    ),
  /** Close the incident pausing the caller's factory; its admissions resume. */
  closeIncident: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryProjectInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.closeIncident(ctx.userId, input.projectId)),
    ),
  /** Lift the account usage limit pause of the caller's factories; held runs continue. */
  resumeAccountLimit: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryProjectInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.resumeAccountLimit(ctx.userId, input.projectId)),
    ),
  /** Parallel feature lanes of the caller's factory (openspec factory-lanes). */
  lanes: router({
    list: projectProcedure('view')
      .input(factoryProjectInput)
      .query(async ({ ctx, input }) =>
        unwrap(await ctx.ports.factory.lanes(ctx.userId, input.projectId)),
      ),
    remove: projectProcedure('steer', CONTROL_FORBIDDEN)
      .input(factoryLaneInput)
      .mutation(async ({ ctx, input }) =>
        unwrap(await ctx.ports.factory.removeLane(ctx.userId, input.projectId, input.name)),
      ),
    sync: projectProcedure('steer', CONTROL_FORBIDDEN)
      .input(factoryLaneInput)
      .mutation(async ({ ctx, input }) =>
        unwrap(await ctx.ports.factory.syncLane(ctx.userId, input.projectId, input.name)),
      ),
    finish: projectProcedure('steer', CONTROL_FORBIDDEN)
      .input(factoryLaneInput)
      .mutation(async ({ ctx, input }) =>
        unwrap(await ctx.ports.factory.finishLane(ctx.userId, input.projectId, input.name)),
      ),
    /** Change a lane's own base or finish branch. */
    setBranches: projectProcedure('steer', CONTROL_FORBIDDEN)
      .input(setFactoryLaneBranchesInput)
      .mutation(async ({ ctx, input }) =>
        unwrap(await ctx.ports.factory.setLaneBranches(ctx.userId, input)),
      ),
  }),
  /** Guided factory flow configuration setup (openspec factory-flow-bootstrap, D4). */
  startFlowSetup: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryFlowSetupInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.startFlowSetup(ctx.userId, input.projectId, input.flowName)),
    ),
  flowSetup: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryFlowSetupInput)
    .query(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.flowSetup(ctx.userId, input.projectId, input.flowName)),
    ),
  confirmFlowSetup: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factoryConfirmFlowSetupInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.factory.confirmFlowSetup(
          ctx.userId,
          input.projectId,
          input.setupId,
          input.fileSha,
          input.variant,
        ),
      ),
    ),
  openFlowSetupPullRequest: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factorySetupIdInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(
        await ctx.ports.factory.openFlowSetupPullRequest(
          ctx.userId,
          input.projectId,
          input.setupId,
        ),
      ),
    ),
  discardFlowSetup: projectProcedure('steer', CONTROL_FORBIDDEN)
    .input(factorySetupIdInput)
    .mutation(async ({ ctx, input }) =>
      unwrap(await ctx.ports.factory.discardFlowSetup(ctx.userId, input.projectId, input.setupId)),
    ),
});
