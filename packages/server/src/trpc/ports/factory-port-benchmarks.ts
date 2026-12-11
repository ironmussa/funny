/**
 * Benchmark suite procedures (`listBenchmarkRuns`, `startBenchmark`,
 * `cancelBenchmark`, `benchmarkResults`) for `factoryPort`
 * (openspec factory-definition-and-measurement, D7).
 */

import { failure, type FactoryPort } from '@funny/api';
import { err, ok } from 'neverthrow';

import {
  checkBenchmarkTrialLimit,
  createFactoryBenchmarksRepository,
  type FactoryBenchmarksRepository,
} from '../../services/factory/benchmarks/index.js';
import type { FactoryScope } from './factory-port-shared.js';

export function benchmarkPortMethods(
  scope: Pick<FactoryScope, 'ownFactory'>,
  benchmarks: FactoryBenchmarksRepository = createFactoryBenchmarksRepository(),
): Pick<
  FactoryPort,
  'listBenchmarkRuns' | 'startBenchmark' | 'cancelBenchmark' | 'benchmarkResults'
> {
  return {
    async listBenchmarkRuns(userId, projectId) {
      const scoped = await scope.ownFactory(userId, projectId);
      if (scoped.isErr()) return err(scoped.error);
      if (!scoped.value) return ok([]);
      return ok(await benchmarks.listRuns(scoped.value));
    },

    async startBenchmark(userId, input) {
      const scoped = await scope.ownFactory(userId, input.projectId);
      if (scoped.isErr()) return err(scoped.error);
      if (!scoped.value) {
        return err(failure(404, 'No factory configured for this project'));
      }
      const limitCheck = checkBenchmarkTrialLimit(input.suite);
      if (!limitCheck.ok) {
        return err(
          failure(
            400,
            `Suite "${input.suite.name}" would run ${limitCheck.trialCount} trials, which exceeds the limit of ${limitCheck.limit}`,
          ),
        );
      }
      const run = await benchmarks.createRun({
        factoryId: scoped.value,
        startedByUserId: userId,
        suite: input.suite,
        suiteCommit: input.suiteCommit ?? null,
      });
      return ok(run);
    },

    async cancelBenchmark(userId, input) {
      const scoped = await scope.ownFactory(userId, input.projectId);
      if (scoped.isErr()) return err(scoped.error);
      const cancelled = scoped.value
        ? await benchmarks.cancelRun(scoped.value, input.benchmarkRunId)
        : null;
      return cancelled ? ok(cancelled) : err(failure(404, 'Benchmark run not found'));
    },

    async benchmarkResults(userId, input) {
      const scoped = await scope.ownFactory(userId, input.projectId);
      if (scoped.isErr()) return err(scoped.error);
      const results = scoped.value
        ? await benchmarks.getResults(scoped.value, input.benchmarkRunId)
        : null;
      return results ? ok(results) : err(failure(404, 'Benchmark run not found'));
    },
  };
}
