/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Parses and validates `.funny/benchmarks/<suite>/suite.yaml` files and checks
 * the per-suite trial limit (default 20).
 */

import {
  benchmarkSuiteSchema,
  DEFAULT_BENCHMARK_MAX_TRIALS,
  type BenchmarkSuite,
} from '@funny/shared/contracts/factory-benchmarks';
import { errorMessage } from '@funny/shared/errors';
import { parse as parseYaml } from 'yaml';

export type BenchmarkSuiteParseResult =
  | { ok: true; value: BenchmarkSuite }
  | { ok: false; errors: string[] };

export function parseBenchmarkSuiteYaml(raw: string): BenchmarkSuiteParseResult {
  let parsedYaml: unknown;
  try {
    parsedYaml = parseYaml(raw);
  } catch (error) {
    return { ok: false, errors: [`Invalid YAML: ${errorMessage(error)}`] };
  }
  const result = benchmarkSuiteSchema.safeParse(parsedYaml);
  if (!result.success) {
    return {
      ok: false,
      errors: result.error.issues.map((issue) => {
        const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
        return `${path}${issue.message}`;
      }),
    };
  }
  return { ok: true, value: result.data };
}

export function checkBenchmarkTrialLimit(
  suite: BenchmarkSuite,
):
  | { ok: true; trialCount: number; limit: number }
  | { ok: false; trialCount: number; limit: number } {
  const trialCount = suite.tasks.length * suite.configurations.length;
  const limit = suite.max_trials ?? DEFAULT_BENCHMARK_MAX_TRIALS;
  if (trialCount > limit) {
    return { ok: false, trialCount, limit };
  }
  return { ok: true, trialCount, limit };
}
