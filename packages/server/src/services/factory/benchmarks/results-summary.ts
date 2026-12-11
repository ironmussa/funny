/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Pure aggregation of benchmark trials into per-configuration summaries and
 * per-task comparisons (openspec factory-definition-and-measurement, D7).
 */

import {
  LOW_SAMPLE_TRIAL_THRESHOLD,
  type BenchmarkRunState,
  type FactoryBenchmarkConfigSummary,
  type FactoryBenchmarkRunResults,
  type FactoryBenchmarkTaskRow,
  type FactoryBenchmarkTrialView,
} from '@funny/shared/contracts/factory-benchmarks';

function medianDuration(trials: readonly FactoryBenchmarkTrialView[]): number | null {
  const durations = trials
    .flatMap((t) => (t.durationMs !== null ? [t.durationMs] : []))
    .sort((a, b) => a - b);
  if (durations.length === 0) return null;
  const mid = Math.floor(durations.length / 2);
  return durations.length % 2 === 0
    ? Math.round((durations[mid - 1] + durations[mid]) / 2)
    : durations[mid];
}

function tallyScorerLabels(
  trials: readonly FactoryBenchmarkTrialView[],
): FactoryBenchmarkConfigSummary['scorerLabels'] {
  const scorerLabels: FactoryBenchmarkConfigSummary['scorerLabels'] = {};
  for (const trial of trials) {
    for (const [scorer, label] of Object.entries(trial.scorerLabels)) {
      const counts = scorerLabels[scorer] ?? {};
      counts[label] = (counts[label] ?? 0) + 1;
      scorerLabels[scorer] = counts;
    }
  }
  return scorerLabels;
}

function summarizeConfiguration(
  configurationName: string,
  trials: readonly FactoryBenchmarkTrialView[],
): FactoryBenchmarkConfigSummary {
  const provedTrials = trials.filter((t) => t.state === 'proved').length;
  const failedTrials = trials.filter((t) => t.state === 'failed').length;
  const cancelledTrials = trials.filter((t) => t.state === 'cancelled').length;
  const networkOpenCount = trials.filter((t) => !t.networkPolicyEnforced).length;
  const fixSum = trials.reduce((acc, t) => acc + t.agentFixes, 0);

  return {
    configurationName,
    totalTrials: trials.length,
    provedTrials,
    failedTrials,
    cancelledTrials,
    medianDurationMs: medianDuration(trials),
    meanAgentFixes: trials.length > 0 ? Math.round((fixSum / trials.length) * 100) / 100 : null,
    networkOpenCount,
    scorerLabels: tallyScorerLabels(trials),
  };
}

function buildTaskRows(trials: readonly FactoryBenchmarkTrialView[]): FactoryBenchmarkTaskRow[] {
  const byTask = new Map<string, FactoryBenchmarkTaskRow>();
  for (const trial of trials) {
    let row = byTask.get(trial.taskId);
    if (!row) {
      row = {
        taskId: trial.taskId,
        issueNumber: trial.issueNumber,
        baseSha: trial.baseSha,
        outcomes: {},
      };
      byTask.set(trial.taskId, row);
    }
    row.outcomes[trial.configurationName] = {
      state: trial.state,
      durationMs: trial.durationMs,
      agentFixes: trial.agentFixes,
      networkPolicyEnforced: trial.networkPolicyEnforced,
      scorerLabels: trial.scorerLabels,
    };
  }
  return [...byTask.values()];
}

export function summarizeBenchmarkRun(
  run: {
    id: string;
    suiteName: string;
    suiteCommit: string | null;
    state: BenchmarkRunState;
    createdAt: string;
    endedAt: string | null;
  },
  trials: readonly FactoryBenchmarkTrialView[],
): FactoryBenchmarkRunResults {
  const byConfig = new Map<string, FactoryBenchmarkTrialView[]>();
  let hasScorers = false;

  for (const trial of trials) {
    const list = byConfig.get(trial.configurationName) ?? [];
    list.push(trial);
    byConfig.set(trial.configurationName, list);
    if (Object.keys(trial.scorerLabels).length > 0) hasScorers = true;
  }

  const configurations = [...byConfig.entries()].map(([name, list]) =>
    summarizeConfiguration(name, list),
  );
  const minConfigTrials = configurations.reduce(
    (min, cfg) => Math.min(min, cfg.totalTrials),
    Number.POSITIVE_INFINITY,
  );

  return {
    runId: run.id,
    suiteName: run.suiteName,
    suiteCommit: run.suiteCommit,
    state: run.state,
    totalTrials: trials.length,
    lowSampleNote: configurations.length > 0 && minConfigTrials < LOW_SAMPLE_TRIAL_THRESHOLD,
    hasScorers,
    createdAt: run.createdAt,
    endedAt: run.endedAt,
    configurations,
    tasks: buildTaskRows(trials),
  };
}
