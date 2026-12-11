/**
 * Comparative results view for a finished or in-progress benchmark suite run
 * (openspec factory-definition-and-measurement, D7).
 *
 * Shows counts beside every share, marks trials that ran with open network,
 * shows a low-sample note under 5 trials per configuration, and omits scorer
 * columns when no scorers ran.
 */

import type {
  FactoryBenchmarkConfigSummary,
  FactoryBenchmarkRunResults,
} from '@funny/shared/contracts/factory-benchmarks';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export interface FactoryBenchmarkResultsProps {
  results: FactoryBenchmarkRunResults;
  onCancel?: (benchmarkRunId: string) => void;
  cancelling?: boolean;
}

function formatDuration(ms: number | null): string {
  if (ms === null) return '—';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem === 0 ? `${minutes}m` : `${minutes}m ${rem}s`;
}

function formatShare(proved: number, total: number): string {
  if (total === 0) return '0 of 0';
  const pct = Math.round((proved / total) * 100);
  return `${proved} of ${total} (${pct}%)`;
}

function formatScorerSummary(config: FactoryBenchmarkConfigSummary): string {
  const entries = Object.entries(config.scorerLabels);
  if (entries.length === 0) return '—';
  return entries
    .map(([scorer, labels]) => {
      const tallies = Object.entries(labels)
        .map(([label, count]) => `${label}: ${count}`)
        .join(', ');
      return `${scorer} (${tallies})`;
    })
    .join(' · ');
}

export function FactoryBenchmarkResults({
  results,
  onCancel,
  cancelling = false,
}: FactoryBenchmarkResultsProps) {
  const configNames = results.configurations.map((c) => c.configurationName);

  return (
    <div className="bg-card text-card-foreground space-y-4 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-medium">{results.suiteName}</h3>
          <Badge variant="outline">{results.state}</Badge>
          <span className="text-muted-foreground text-xs">{results.totalTrials} trials</span>
        </div>
        {results.state === 'running' && onCancel ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={cancelling}
            onClick={() => onCancel(results.runId)}
          >
            Cancel suite
          </Button>
        ) : null}
      </div>

      {results.lowSampleNote ? (
        <p className="text-muted-foreground text-xs" role="note">
          Fewer than 5 trials per configuration — treat percentage shares with caution.
        </p>
      ) : null}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="text-muted-foreground border-b">
              <th className="py-1.5 pr-3 font-medium">Configuration</th>
              <th className="py-1.5 pr-3 font-medium">Proved</th>
              <th className="py-1.5 pr-3 font-medium">Median duration</th>
              <th className="py-1.5 pr-3 font-medium">Mean fixes</th>
              {results.hasScorers ? <th className="py-1.5 pr-3 font-medium">Scorers</th> : null}
              <th className="py-1.5 font-medium">Network</th>
            </tr>
          </thead>
          <tbody>
            {results.configurations.map((cfg) => (
              <tr key={cfg.configurationName} className="border-b last:border-b-0">
                <td className="py-1.5 pr-3 font-medium">{cfg.configurationName}</td>
                <td className="py-1.5 pr-3">{formatShare(cfg.provedTrials, cfg.totalTrials)}</td>
                <td className="py-1.5 pr-3">{formatDuration(cfg.medianDurationMs)}</td>
                <td className="py-1.5 pr-3">
                  {cfg.meanAgentFixes === null ? '—' : String(cfg.meanAgentFixes)}
                </td>
                {results.hasScorers ? (
                  <td className="py-1.5 pr-3">{formatScorerSummary(cfg)}</td>
                ) : null}
                <td className="py-1.5">
                  {cfg.networkOpenCount > 0 ? (
                    <Badge variant="secondary">network open ({cfg.networkOpenCount})</Badge>
                  ) : (
                    <span className="text-muted-foreground">enforced</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {results.tasks.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-muted-foreground border-b">
                <th className="py-1.5 pr-3 font-medium">Task</th>
                {configNames.map((name) => (
                  <th key={name} className="py-1.5 pr-3 font-medium">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {results.tasks.map((task) => (
                <tr key={task.taskId} className="border-b last:border-b-0">
                  <td className="py-1.5 pr-3 font-medium">
                    {task.taskId} (#{task.issueNumber})
                  </td>
                  {configNames.map((name) => {
                    const outcome = task.outcomes[name];
                    return (
                      <td key={name} className="py-1.5 pr-3">
                        {outcome ? (
                          <span className="inline-flex items-center gap-1">
                            <span>{outcome.state}</span>
                            {!outcome.networkPolicyEnforced ? (
                              <span className="text-muted-foreground">(network open)</span>
                            ) : null}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
