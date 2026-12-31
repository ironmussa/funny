import type {
  CreateAutomationRequest,
  RunTriageStatus,
  UpdateAutomationRequest,
} from '@funny/shared';
import type { AutomationCheck, CheckTrialRef } from '@funny/shared/contracts/automations';

import { trpc, trpcCall } from './_trpc';

const procedures = trpc.automations;

export const automationsApi = {
  listAutomations: (projectId?: string) => trpcCall(() => procedures.list.query({ projectId })),
  getAutomation: (id: string) => trpcCall(() => procedures.get.query({ id })),
  repository: (projectId: string) => trpcCall(() => procedures.repository.query({ projectId })),
  checkRepository: (projectId: string) =>
    trpcCall(() => procedures.checkRepository.mutate({ projectId })),
  turnOnAutomation: (input: { id: string; checkVersion: string }) =>
    trpcCall(() => procedures.turnOn.mutate(input)),
  turnOffAutomation: (id: string) => trpcCall(() => procedures.turnOff.mutate({ id })),
  saveToRepository: (input: { id: string; definitionId: string }) =>
    trpcCall(() => procedures.saveToRepository.mutate(input)),
  createAutomation: (data: CreateAutomationRequest) =>
    trpcCall(() => procedures.create.mutate(data)),
  updateAutomation: (id: string, data: UpdateAutomationRequest) =>
    trpcCall(() => procedures.update.mutate({ id, data })),
  deleteAutomation: (id: string) => trpcCall(() => procedures.remove.mutate({ id })),
  triggerAutomation: (id: string) => trpcCall(() => procedures.trigger.mutate({ id })),
  tryCheck: (data: { projectId: string; check: AutomationCheck }) =>
    trpcCall(() => procedures.tryCheck.mutate(data)),
  checkTrial: (trial: CheckTrialRef) => trpcCall(() => procedures.checkTrial.query(trial)),
  listAutomationRuns: (automationId: string) =>
    trpcCall(() => procedures.runs.query({ id: automationId })),
  getAutomationInbox: (options?: { projectId?: string; triageStatus?: string }) =>
    trpcCall(() => procedures.inbox.query(options)),
  getAutomationRun: (id: string) => trpcCall(() => procedures.run.query({ id })),
  runAgain: (id: string) => trpcCall(() => procedures.runAgain.mutate({ id })),
  retryRunIssues: (id: string) => trpcCall(() => procedures.retryIssues.mutate({ id })),
  triageRun: (runId: string, triageStatus: RunTriageStatus) =>
    trpcCall(() => procedures.triageRun.mutate({ runId, triageStatus })),
};
