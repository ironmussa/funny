import type { Meta, StoryObj } from '@storybook/react-vite';

import { FactoryBenchmarkResults } from './FactoryBenchmarkResults';

const meta: Meta<typeof FactoryBenchmarkResults> = {
  title: 'Factory/FactoryBenchmarkResults',
  component: FactoryBenchmarkResults,
};

export default meta;
type Story = StoryObj<typeof FactoryBenchmarkResults>;

export const WithScorersAndLowSample: Story = {
  args: {
    results: {
      runId: 'bench-1',
      suiteName: 'core-regressions',
      suiteCommit: 'a'.repeat(40),
      state: 'completed',
      totalTrials: 4,
      lowSampleNote: true,
      hasScorers: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      endedAt: '2026-01-01T00:10:00.000Z',
      configurations: [
        {
          configurationName: 'sonnet',
          totalTrials: 2,
          provedTrials: 2,
          failedTrials: 0,
          cancelledTrials: 0,
          medianDurationMs: 120_000,
          meanAgentFixes: 0.5,
          networkOpenCount: 0,
          scorerLabels: { quality: { pass: 2 } },
        },
        {
          configurationName: 'codex',
          totalTrials: 2,
          provedTrials: 1,
          failedTrials: 1,
          cancelledTrials: 0,
          medianDurationMs: 90_000,
          meanAgentFixes: 1,
          networkOpenCount: 2,
          scorerLabels: { quality: { pass: 1, fail: 1 } },
        },
      ],
      tasks: [
        {
          taskId: 'fix-auth',
          issueNumber: 101,
          baseSha: 'b'.repeat(40),
          outcomes: {
            sonnet: {
              state: 'proved',
              durationMs: 120_000,
              agentFixes: 0,
              networkPolicyEnforced: true,
              scorerLabels: { quality: 'pass' },
            },
            codex: {
              state: 'failed',
              durationMs: 90_000,
              agentFixes: 1,
              networkPolicyEnforced: false,
              scorerLabels: { quality: 'fail' },
            },
          },
        },
      ],
    },
  },
};
