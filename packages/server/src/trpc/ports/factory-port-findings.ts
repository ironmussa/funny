/**
 * The run findings methods (`findings`, `dismissFinding`) of the `factory`
 * tRPC port (openspec project-orchestrator-tools, D10): what the agent
 * implementing a run of the caller's factory noticed outside its ticket, and a
 * member's dismissal of one. A finding never changes its run.
 */

import { failure, type ApiFailure, type FactoryPort } from '@funny/api';
import { errAsync } from 'neverthrow';

import { audit } from '../../lib/audit.js';
import { liveFindingTools } from '../../services/factory/engine/index.js';
import {
  createFindingsRepository,
  publicFinding,
  type FindingsRepository,
} from '../../services/factory/runs/index.js';
import { storageFailure, type FactoryPortDeps, type FactoryScope } from './factory-port-shared.js';

export function findingPortMethods(
  { runs }: FactoryPortDeps,
  { ownFactory }: FactoryScope,
  findings: FindingsRepository = createFindingsRepository(),
): Pick<FactoryPort, 'findings' | 'dismissFinding'> {
  return {
    async findings(userId, projectId, runId) {
      return ownFactory(userId, projectId).andThen((factoryId) =>
        runs
          .get(runId)
          .mapErr(storageFailure)
          .andThen((run) =>
            run && run.factoryId === factoryId
              ? findings
                  .listForRun(runId)
                  .mapErr(storageFailure)
                  .map((list) => list.map(publicFinding))
              : errAsync<never, ApiFailure>(failure(404, 'Run not found')),
          ),
      );
    },

    async dismissFinding(userId, input) {
      return liveFindingTools()
        .dismissByMember(userId, input.projectId, input.findingId, input.reason)
        .mapErr((error): ApiFailure => {
          if (error.kind === 'not-found') return failure(404, error.message);
          if (error.kind === 'conflict') return failure(409, error.message);
          if (error.kind === 'refused') return failure(400, error.message);
          return storageFailure(error);
        })
        .andTee((finding) =>
          audit({
            action: 'factory.finding_dismissed',
            actorId: userId,
            detail: `Factory run finding ${finding.id} dismissed: ${input.reason}`,
            meta: { projectId: input.projectId, runId: finding.runId, findingId: finding.id },
          }),
        );
    },
  };
}
