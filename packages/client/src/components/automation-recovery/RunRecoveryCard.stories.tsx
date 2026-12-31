import type { AutomationRun } from '@funny/shared';
import { AUTOMATION_RUN_FAILURES } from '@funny/shared/contracts/automations';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';

import '@/i18n/config';
import { withSampleProject } from '@/data/projects/testing';

import { RunRecoveryCard } from './RunRecoveryCard';

const run = (fields: Partial<AutomationRun>): AutomationRun => ({
  id: 'run-1',
  automationId: 'auto-1',
  status: 'failed',
  triageStatus: 'pending',
  startedAt: '2026-12-28T07:00:00.000Z',
  completedAt: '2026-12-28T07:01:00.000Z',
  ...fields,
});

const RUNS: AutomationRun[] = [
  run({}),
  run({
    solvedBy: { runId: 'run-2', completedAt: '2026-12-29T07:10:00.000Z' },
  }),
  run({ failure: 'issues', canRetryIssues: true }),
  ...AUTOMATION_RUN_FAILURES.map((failure) => run({ failure })),
].map((failed, index) => ({ ...failed, id: `run-${index}` }));

const meta: Meta<typeof RunRecoveryCard> = {
  title: 'Automation/RunRecoveryCard',
  component: RunRecoveryCard,
  decorators: [
    (Story) => (
      <MemoryRouter>
        <Story />
      </MemoryRouter>
    ),
  ],
};
export default meta;

/** Every cause, first the runs with none, solved by a later one, and with pending issues. */
export const EveryCause: StoryObj<typeof RunRecoveryCard> = {
  render: () => {
    withSampleProject();
    return (
      <div className="w-[720px] max-w-full space-y-3 p-4">
        {RUNS.map((failed) => (
          <RunRecoveryCard
            key={failed.id}
            item={{
              run: failed,
              automation: { id: 'auto-1', projectId: 'proj-1', name: 'Flaky tests' },
            }}
            onContinue={failed.failure === 'interrupted' ? () => undefined : undefined}
          />
        ))}
      </div>
    );
  },
};
