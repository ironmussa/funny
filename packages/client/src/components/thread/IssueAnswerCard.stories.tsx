import type { Automation } from '@funny/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';

import '@/i18n/config';
import { seedAutomations } from '@/data/automations/testing';
import { seedFactoryRuns, seedFactorySettings } from '@/data/factory/testing';
import { buildThread, seedThreadIndex } from '@/data/threads/testing';
import { ThreadProvider } from '@/stores/thread-context';

import { MessageContent } from './MessageContent';

const ANSWER = {
  issues: [
    {
      title: 'Six ReviewPane tests have been skipped since March for a reason that is gone',
      body: 'All six tests in `ReviewPane.test.tsx` are skipped.\n\n- Remove the `skip`\n- Run the suite',
      findings: ['FhN1B4xr326e', 'SA3p9AzdxhG4'],
    },
    {
      title: 'The only test that the real Claude Code runs /compact is never run',
      body: '`sdk-compaction.integration.test.ts` runs only by hand.',
      findings: ['oq-Lpp7Rqhtn'],
    },
  ],
  dismissed: [
    {
      finding: 'jOz-8dH4RTNS',
      reason:
        "The copies must stay apart: `factory/host/types.ts` holds the **factory**'s own types.",
    },
  ],
};

const FINDING = JSON.stringify({
  id: 'duplicate:packages/core/src/github-app/pull-requests.ts + packages/server/src/services/factory/host/types.ts',
  copies: 1,
  largest: [
    {
      lines: 40,
      places: [
        'packages/core/src/github-app/pull-requests.ts:21-60',
        'packages/server/src/services/factory/host/types.ts:28-65',
      ],
    },
  ],
});

const AUTOMATION: Automation = {
  id: 'a1',
  projectId: 'p1',
  userId: 'user-1',
  name: 'Skipped tests',
  prompt: '',
  schedule: '0 9 * * *',
  provider: 'claude',
  model: 'sonnet',
  mode: 'local',
  permissionMode: 'autoEdit',
  runsIn: 'worktree',
  enabled: true,
  maxRunHistory: 20,
  createdAt: '2026-12-28T00:00:00Z',
  updatedAt: '2026-12-28T00:00:00Z',
};

const meta = {
  title: 'Thread/IssueAnswerCard',
  component: MessageContent,
  decorators: [
    (Story) => (
      <ThreadProvider threadId={null}>
        <div className="w-[640px]">
          <Story />
        </div>
      </ThreadProvider>
    ),
  ],
} satisfies Meta<typeof MessageContent>;

export default meta;

/** The end of an automation's thread: its proposals instead of their json. */
export const Proposals: StoryObj<typeof meta> = {
  args: {
    content: `I checked them all.\n\n\`\`\`json\n${JSON.stringify(ANSWER, null, 2)}\n\`\`\``,
  },
};

/** Its run ended and one issue was opened: what the user can do about it. */
export const Opened: StoryObj<typeof meta> = {
  args: Proposals.args,
  beforeEach: () => {
    seedThreadIndex({
      threadsById: { 't-auto': buildThread({ id: 't-auto', projectId: 'p1', readOnly: true }) },
    });
    seedFactorySettings('p1', null);
    seedFactoryRuns('p1', []);
    seedAutomations({
      inbox: [
        {
          run: {
            id: 'r1',
            automationId: 'a1',
            threadId: 't-auto',
            status: 'completed',
            triageStatus: 'pending',
            startedAt: '2026-12-28T00:00:00Z',
            issues: [
              {
                number: 848,
                url: 'https://github.com/ironmussa/funny/issues/848',
                findings: 1,
                findingIds: ['oq-Lpp7Rqhtn'],
              },
            ],
            dismissed: [{ id: 'jOz-8dH4RTNS', finding: FINDING, reason: '' }],
          },
          automation: AUTOMATION,
        },
      ],
    });
  },
  render: (args) => (
    <MemoryRouter>
      <ThreadProvider threadId="t-auto">
        <MessageContent {...args} />
      </ThreadProvider>
    </MemoryRouter>
  ),
};
