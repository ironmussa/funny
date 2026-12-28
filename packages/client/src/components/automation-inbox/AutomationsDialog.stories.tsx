import type { Automation } from '@funny/shared';
import type { RepoAutomation } from '@funny/shared/contracts/automations';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';

import '@/i18n/config';
import { keepRepoAutomations } from '@/data/automations/repository';
import { seedAutomations } from '@/data/automations/testing';
import { withSampleProject } from '@/data/projects/testing';
import { getDataLayer } from '@/data/runtime';

import { AutomationsDialog } from './AutomationsDialog';

const own = (fields: Partial<Automation>): Automation => ({
  id: 'a1',
  projectId: 'proj-1',
  userId: 'user-1',
  name: 'Daily issue triage',
  prompt: 'Review all open issues and label them by priority',
  schedule: '0 9 * * *',
  provider: 'claude',
  model: 'sonnet',
  mode: 'local',
  permissionMode: 'autoEdit',
  runsIn: 'worktree',
  maxRunHistory: 10,
  enabled: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...fields,
});

const defined = (id: string, name: string, fields: Partial<RepoAutomation>): RepoAutomation => ({
  id,
  path: `.funny/automations/${id}.yaml`,
  removed: false,
  definition: {
    id,
    name,
    prompt: 'Check each finding, and\n  read its file.\n- one\n- two',
    schedule: '0 5 * * 2',
    model: 'opus-5.6',
    check: { command: `bun scripts/${id}.ts`, findings_exit_codes: [0], timeout_minutes: 3 },
  },
  url: 'https://github.com/acme/app',
  checkVersion: 'v1',
  enabled: false,
  awaitsApproval: false,
  canTurnOff: false,
  ...fields,
});

const meta = {
  title: 'Automations/AutomationsDialog',
  component: AutomationsDialog,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof AutomationsDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every project's: made in funny and defined by a repository, on and off. */
export const AllProjects: Story = {
  args: { open: true, projectId: null, onClose: () => {} },
  render: (args) => {
    withSampleProject();
    seedAutomations({
      automations: [
        own({}),
        own({ id: 'a2', name: 'Weekly report', enabled: false }),
        own({
          id: 'a3',
          name: 'Dead code',
          source: 'repo',
          model: 'opus-5.6',
          check: { command: 'bunx knip', findings_exit_codes: [0], timeout_minutes: 3 },
          lastRunAt: '2026-12-26T09:00:00.000Z',
        }),
        own({ id: 'a4', name: 'Flaky tests', source: 'repo' }),
      ],
    });
    keepRepoAutomations(getDataLayer(), 'proj-1', {
      automations: [
        defined('dead-code', 'Dead code', {
          enabled: true,
          automationId: 'a3',
          canTurnOff: true,
          owner: { name: 'Ana', isYou: true },
        }),
        defined('old-duplicates', 'Old duplicates', {}),
        defined('disabled-tests', 'Disabled tests', {
          enabled: true,
          owner: { name: 'Leo', isYou: false },
        }),
        defined('flaky-tests', 'Flaky tests', {
          enabled: true,
          awaitsApproval: true,
          automationId: 'a4',
          canTurnOff: true,
          owner: { name: 'Ana', isYou: true },
        }),
        defined('old-issues', 'Old issues', { error: 'schedule: not a cron' }),
      ],
    });
    return (
      <MemoryRouter>
        <AutomationsDialog {...args} />
      </MemoryRouter>
    );
  },
};
