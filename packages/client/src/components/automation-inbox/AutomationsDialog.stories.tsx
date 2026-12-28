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

/** As a file has it: its lines broken at some width, lists, and code. */
const PROMPT = `There are three kinds of finding:
- \`check-not-run:<file>\`: a check of \`scripts/fitness/\` that no hook, no workflow and no \`lint\` runs, so nothing holds
  its rule. \`script\` is its name in package.json;
- \`import-cycle:<file>\`: \`size\` files that import each other in a circle. The hooks already stop a circle of code that
  runs, so most of these are closed by a type;
- \`package-cycle:<folder>\`: the same between packages of the workspace.

For a check, read what it holds and whether another one holds the same. Look at its list of
exceptions and count, from the code, what it would report today. Say whether to run it, or to remove it.
For a circle, find which import closes it and what is shared: usually a type that lives in the file of who uses it.
<!-- A comment is shown too. -->

Propose one issue for the checks, and one per circle, first the ones that cross folders.
Write facts first: the imports with their lines, what is shared, and who else imports those files.`;

const defined = (id: string, name: string, fields: Partial<RepoAutomation>): RepoAutomation => ({
  id,
  path: `.funny/automations/${id}.yaml`,
  removed: false,
  definition: {
    id,
    name,
    prompt: PROMPT,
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
