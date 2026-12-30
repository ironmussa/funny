/**
 * The caller's issue factory for a project (change issue-factory): settings,
 * runs and the queue of issues sent to it (change factory-manual-queue), over tRPC.
 */
import type {
  FactoryChangeKind,
  RunFactoryFlowInput,
  SaveFactorySettingsInput,
  SaveFactoryTriggerInput,
  SubmitFactoryIssuesInput,
} from '@funny/shared/contracts/factory';
import type { FactoryDefinableField } from '@funny/shared/contracts/factory-definition';
import type { DismissFindingInput } from '@funny/shared/contracts/factory-findings';
import type { AnswerFactoryGateInput } from '@funny/shared/contracts/factory-gates';
import type { SetFactoryLaneBranchesInput } from '@funny/shared/contracts/factory-lane-branches';
import type { FactoryOutcomePeriod } from '@funny/shared/contracts/factory-outcome-periods';
import type { FactoryOutcomesSelection } from '@funny/shared/contracts/factory-outcomes';

import { trpc, trpcCall } from './_trpc';

export type {
  FactoryFlowAgentStep,
  FactoryFlowProblem,
  FactoryFlowSetupRuleCheckRun,
  FactoryFlowSetupRuleVerdict,
  FactoryFlowSetupView,
  FactoryFlowValidation,
  FactoryIssuelessFlow,
  FactoryLaneFinishResult,
  FactoryLaneSyncResult,
  FactoryMode,
  FactoryQueueCiProposal,
  FactoryQueueClearResult,
  FactoryQueueRun,
  FactoryReadiness,
  FactoryRegressionProof,
  FactoryRun,
  FactorySettings,
  FactoryStepOverride,
  FactoryStepOverrides,
  FactorySubmitResult,
  FactoryTrigger,
  FactoryWaitReason,
  SaveFactorySettingsInput,
} from '@funny/shared/contracts/factory';
export type {
  FactoryLaneBranchesResult,
  SetFactoryLaneBranchesInput,
} from '@funny/shared/contracts/factory-lane-branches';

const procedures = trpc.factory;

export const factoryApi = {
  getSettings: (projectId: string) => trpcCall(() => procedures.settings.query({ projectId })),
  saveSettings: (data: SaveFactorySettingsInput) => trpcCall(() => procedures.save.mutate(data)),
  dropOverride: (projectId: string, field: FactoryDefinableField) =>
    trpcCall(() => procedures.dropOverride.mutate({ projectId, field })),
  listRuns: (projectId: string) => trpcCall(() => procedures.runs.query({ projectId })),
  /** The run list, or what changed in it since `version` (then `runs: null`). */
  listRunsSince: (projectId: string, version?: string) =>
    trpcCall(() => procedures.runsSince.query({ projectId, version, changes: true })),
  getOutcomes: (projectId: string, selection: FactoryOutcomesSelection) =>
    trpcCall(() => procedures.outcomes.query({ projectId, ...selection })),
  getOutcomeSeries: (projectId: string, period: FactoryOutcomePeriod, count: number) =>
    trpcCall(() => procedures.outcomeSeries.query({ projectId, period, count })),
  listGates: (projectId: string, runId: string) =>
    trpcCall(() => procedures.gates.query({ projectId, runId })),
  answerGate: (input: AnswerFactoryGateInput) =>
    trpcCall(() => procedures.answerGate.mutate(input)),
  listFindings: (projectId: string, runId: string) =>
    trpcCall(() => procedures.findings.query({ projectId, runId })),
  dismissFinding: (input: DismissFindingInput) =>
    trpcCall(() => procedures.dismissFinding.mutate(input)),
  listActiveRuns: () => trpcCall(() => procedures.activeRuns.query()),
  listQueueRuns: () => trpcCall(() => procedures.queueRuns.query()),
  getRun: (projectId: string, runId: string) =>
    trpcCall(() => procedures.run.query({ projectId, runId })),
  listQueueLanes: () => trpcCall(() => procedures.queueLanes.query()),
  stopRun: (projectId: string, runId: string) =>
    trpcCall(() => procedures.stopRun.mutate({ projectId, runId })),
  retryRun: (projectId: string, runId: string, discardUnsaved = false) =>
    trpcCall(() => procedures.retryRun.mutate({ projectId, runId, discardUnsaved })),
  splitRun: (projectId: string, runId: string) =>
    trpcCall(() => procedures.splitRun.mutate({ projectId, runId })),
  approveMerge: (projectId: string, runId: string, expectedSha: string) =>
    trpcCall(() => procedures.approveMerge.mutate({ projectId, runId, expectedSha })),
  markRunDone: (projectId: string, runId: string) =>
    trpcCall(() => procedures.markRunDone.mutate({ projectId, runId })),
  holdRun: (projectId: string, runId: string, reason: string) =>
    trpcCall(() => procedures.holdRun.mutate({ projectId, runId, reason })),
  releaseRun: (projectId: string, runId: string) =>
    trpcCall(() => procedures.releaseRun.mutate({ projectId, runId })),
  approveSpec: (projectId: string, runId: string, revision: number) =>
    trpcCall(() => procedures.approveSpec.mutate({ projectId, runId, revision })),
  reopenSpec: (projectId: string, runId: string) =>
    trpcCall(() => procedures.reopenSpec.mutate({ projectId, runId })),
  closeReplacedPr: (projectId: string, runId: string) =>
    trpcCall(() => procedures.closeReplacedPr.mutate({ projectId, runId })),
  setChangeKind: (projectId: string, runId: string, kind: FactoryChangeKind) =>
    trpcCall(() => procedures.setChangeKind.mutate({ projectId, runId, kind })),
  setLintCleanup: (projectId: string, runId: string, lintCleanup: boolean) =>
    trpcCall(() => procedures.setLintCleanup.mutate({ projectId, runId, lintCleanup })),
  listApprovalRequests: (projectId: string) =>
    trpcCall(() => procedures.approvalRequests.query({ projectId })),
  declineApprovalRequest: (projectId: string, requestId: string) =>
    trpcCall(() => procedures.declineApprovalRequest.mutate({ projectId, requestId })),
  submitIssues: (input: SubmitFactoryIssuesInput) =>
    trpcCall(() => procedures.submitIssues.mutate(input)),
  listFlows: (projectId: string) => trpcCall(() => procedures.flows.query({ projectId })),
  getFlowDefinition: (projectId: string, flowName: string) =>
    trpcCall(() => procedures.flowDefinition.query({ projectId, flowName })),
  readiness: (projectId: string) => trpcCall(() => procedures.readiness.query({ projectId })),
  proposeQueueCi: (projectId: string) =>
    trpcCall(() => procedures.proposeQueueCi.mutate({ projectId })),
  validateFlow: (projectId: string, flowName: string) =>
    trpcCall(() => procedures.validateFlow.query({ projectId, flowName })),
  blockers: (projectId: string, issueNumbers: number[]) =>
    trpcCall(() => procedures.blockers.query({ projectId, issueNumbers })),
  clearQueue: (projectId: string) => trpcCall(() => procedures.clearQueue.mutate({ projectId })),
  stopAll: (projectId: string) => trpcCall(() => procedures.stopAll.mutate({ projectId })),
  closeIncident: (projectId: string) =>
    trpcCall(() => procedures.closeIncident.mutate({ projectId })),
  resumeAccountLimit: (projectId: string) =>
    trpcCall(() => procedures.resumeAccountLimit.mutate({ projectId })),
  // Triggers and runs without an issue (change flow-triggers).
  listTriggers: (projectId: string) => trpcCall(() => procedures.triggers.query({ projectId })),
  saveTrigger: (input: SaveFactoryTriggerInput) =>
    trpcCall(() => procedures.saveTrigger.mutate(input)),
  removeTrigger: (projectId: string, triggerId: string) =>
    trpcCall(() => procedures.removeTrigger.mutate({ projectId, triggerId })),
  getIssuelessFlow: (projectId: string, flowName: string) =>
    trpcCall(() => procedures.issuelessFlow.query({ projectId, flowName })),
  runFlow: (input: RunFactoryFlowInput) => trpcCall(() => procedures.runFlow.mutate(input)),
  // Lanes (openspec factory-lanes).
  listLanes: (projectId: string) => trpcCall(() => procedures.lanes.list.query({ projectId })),
  removeLane: (projectId: string, name: string) =>
    trpcCall(() => procedures.lanes.remove.mutate({ projectId, name })),
  syncLane: (projectId: string, name: string) =>
    trpcCall(() => procedures.lanes.sync.mutate({ projectId, name })),
  finishLane: (projectId: string, name: string) =>
    trpcCall(() => procedures.lanes.finish.mutate({ projectId, name })),
  setLaneBranches: (input: SetFactoryLaneBranchesInput) =>
    trpcCall(() => procedures.lanes.setBranches.mutate(input)),
  // Guided flow setup (openspec factory-flow-bootstrap).
  startFlowSetup: (projectId: string, flowName?: string) =>
    trpcCall(() => procedures.startFlowSetup.mutate({ projectId, flowName })),
  getFlowSetup: (projectId: string, flowName?: string) =>
    trpcCall(() => procedures.flowSetup.query({ projectId, flowName })),
  confirmFlowSetup: (
    projectId: string,
    setupId: string,
    fileSha: string,
    variant: 'rules' | 'opt-out',
  ) => trpcCall(() => procedures.confirmFlowSetup.mutate({ projectId, setupId, fileSha, variant })),
  openFlowSetupPullRequest: (projectId: string, setupId: string) =>
    trpcCall(() => procedures.openFlowSetupPullRequest.mutate({ projectId, setupId })),
  discardFlowSetup: (projectId: string, setupId: string) =>
    trpcCall(() => procedures.discardFlowSetup.mutate({ projectId, setupId })),
};
