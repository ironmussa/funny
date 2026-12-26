import type { Meta, StoryObj } from '@storybook/react-vite';

import '@/i18n/config';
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
  dismissed: [{ finding: 'jOz-8dH4RTNS', reason: 'A measurement, not a behavior test.' }],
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
