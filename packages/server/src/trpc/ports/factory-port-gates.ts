/**
 * The declared-gate methods (`gates`, `answerGate`) of the `factory` tRPC port
 * (openspec factory-definition-and-measurement, task 4.5). Browser-session
 * only: never exposed to agent MCP tools.
 */

import { failure, type ApiFailure, type FactoryPort } from '@funny/api';
import { errAsync, okAsync } from 'neverthrow';

import { audit } from '../../lib/audit.js';
import {
  createFactoryGatesRepository,
  type FactoryGateError,
  type FactoryGatesRepository,
} from '../../services/factory/gates/index.js';
import {
  reschedule,
  storageFailure,
  type FactoryPortDeps,
  type FactoryScope,
} from './factory-port-shared.js';

function gateFailure(error: FactoryGateError): ApiFailure {
  if (error.kind === 'not-found') return failure(404, error.message);
  if (error.kind === 'already-answered' || error.kind === 'head-moved') {
    return failure(409, error.message);
  }
  return storageFailure(error);
}

export function gatePortMethods(
  { runs }: FactoryPortDeps,
  { ownFactory }: FactoryScope,
  gates: FactoryGatesRepository = createFactoryGatesRepository(),
): Pick<FactoryPort, 'gates' | 'answerGate'> {
  return {
    async gates(userId, projectId, runId) {
      return ownFactory(userId, projectId).andThen((factoryId) =>
        runs
          .get(runId)
          .mapErr(storageFailure)
          .andThen((run) =>
            run && run.factoryId === factoryId
              ? gates.listForRun(runId).mapErr(gateFailure)
              : errAsync<never, ApiFailure>(failure(404, 'Run not found')),
          ),
      );
    },

    async answerGate(userId, input) {
      return ownFactory(userId, input.projectId).andThen((factoryId) =>
        runs
          .get(input.runId)
          .mapErr(storageFailure)
          .andThen((run) =>
            run && run.factoryId === factoryId
              ? okAsync(run)
              : errAsync<never, ApiFailure>(failure(404, 'Run not found')),
          )
          .andThen(() =>
            gates
              .answer({
                gateId: input.gateId,
                runId: input.runId,
                decision: input.decision,
                userId,
                comment: input.comment ?? null,
                expectedSha: input.expectedSha ?? null,
              })
              .mapErr(gateFailure),
          )
          .andTee((answered) => {
            audit({
              action: 'factory.merge_approved',
              actorId: userId,
              detail: `Factory gate "${answered.stepId}" ${answered.state} for run ${input.runId}`,
              meta: {
                projectId: input.projectId,
                runId: input.runId,
                gateId: answered.id,
                decision: input.decision,
              },
            });
            void reschedule(factoryId, input.projectId);
          }),
      );
    },
  };
}
