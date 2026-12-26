import type { Meta, StoryObj } from '@storybook/react-vite';

import '@/i18n/config';
import { ThreadProvider } from '@/stores/thread-context';

import { MessageContent } from './MessageContent';

const TRIAGE = {
  decision: 'ready',
  contract: {
    acceptanceCriteria: [
      '`causeOf` in scripts/factory-failures.ts gives a different fixed cause for each reason',
      'A new proof still runs when the head changed',
      '`bun run lint` and `bun run typecheck` pass',
    ],
    likelyPaths: ['scripts/factory-failures.ts', 'packages/server/src/**/proof.ts'],
    riskHints: ['It changes when a run stops'],
    changeKind: 'behavior',
  },
};

const COMMENTS = {
  comments: [
    {
      id: 'c1',
      decision: 'change',
      title: 'Keep the old name',
      reply: 'Right, a caller still uses it.',
      change: 'Restore `causeOf` as an alias.',
    },
    { id: 'c2', decision: 'answer', reply: 'It is cached for a minute.' },
    { id: 'c3', decision: 'no_action' },
  ],
};

const contentOf = (answer: typeof TRIAGE | typeof COMMENTS) =>
  `\`\`\`json\n${JSON.stringify(answer, null, 2)}\n\`\`\``;

const meta = {
  title: 'Thread/FactoryAnswerCard',
  component: MessageContent,
  args: { content: `${contentOf(TRIAGE)}\n\n${contentOf(COMMENTS)}` },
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

/** The end of a triage thread, and of a comment triage: what they decided instead of the json. */
export const Answers: StoryObj<typeof meta> = {};
