import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { FactoryBenchmarkResults } from '@/components/factory-board/FactoryBenchmarkResults';

describe('FactoryBenchmarkResults', () => {
  it('shows counts beside shares, low-sample note, network-open marker, and omits scorer column when absent', () => {
    render(
      <FactoryBenchmarkResults
        results={{
          runId: 'bench-1',
          suiteName: 'regression-suite',
          suiteCommit: 'a'.repeat(40),
          state: 'completed',
          totalTrials: 4,
          lowSampleNote: true,
          hasScorers: false,
          createdAt: '2026-01-01T00:00:00.000Z',
          endedAt: '2026-01-01T00:08:00.000Z',
          configurations: [
            {
              configurationName: 'claude-sonnet',
              totalTrials: 2,
              provedTrials: 2,
              failedTrials: 0,
              cancelledTrials: 0,
              medianDurationMs: 120_000,
              meanAgentFixes: 0.5,
              networkOpenCount: 0,
              scorerLabels: {},
            },
            {
              configurationName: 'codex',
              totalTrials: 2,
              provedTrials: 1,
              failedTrials: 1,
              cancelledTrials: 0,
              medianDurationMs: 95_000,
              meanAgentFixes: 1,
              networkOpenCount: 1,
              scorerLabels: {},
            },
          ],
          tasks: [
            {
              taskId: 'auth-bug',
              issueNumber: 42,
              baseSha: 'b'.repeat(40),
              outcomes: {
                'claude-sonnet': {
                  state: 'proved',
                  durationMs: 120_000,
                  agentFixes: 0,
                  networkPolicyEnforced: true,
                  scorerLabels: {},
                },
                codex: {
                  state: 'failed',
                  durationMs: 95_000,
                  agentFixes: 1,
                  networkPolicyEnforced: false,
                  scorerLabels: {},
                },
              },
            },
          ],
        }}
      />,
    );

    expect(screen.getByText('2 of 2 (100%)')).toBeTruthy();
    expect(screen.getByText('1 of 2 (50%)')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('Fewer than 5 trials');
    expect(screen.getByText('network open (1)')).toBeTruthy();
    expect(screen.queryByText('Scorers')).toBeNull();
  });
});
