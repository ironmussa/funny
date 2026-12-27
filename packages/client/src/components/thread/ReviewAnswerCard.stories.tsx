import type { Meta, StoryObj } from '@storybook/react-vite';

import '@/i18n/config';
import { ThreadProvider } from '@/stores/thread-context';

import { MessageContent } from './MessageContent';

const PASS = {
  sha: 'c61709ef82898c5690aa9f144f3cf810264faeff',
  verdict: 'pass',
  summary: 'A missing worktree now reaches `failThreadOp` as a structured kind.',
  findings: [
    {
      severity: 'low',
      title: 'The new describe separates an existing comment from the test block it explains',
      detail: 'The comment `Message 1 started a cold start` now sits above another block.',
      path: 'packages/runtime/src/__tests__/services/thread-service-messaging.test.ts',
      line: 414,
      axis: 'standards',
    },
  ],
  criteria: [
    {
      id: 'C0',
      status: 'met',
      evidence: { kind: 'code', path: 'packages/runtime/src/services/thread-service.ts', line: 88 },
    },
    {
      id: 'C1',
      status: 'met',
      text: 'A message to a thread without its worktree answers 409',
      evidence: {
        kind: 'test',
        path: 'packages/runtime/src/__tests__/services/thread-service-messaging.test.ts',
        name: 'refuses a message when the worktree is gone',
      },
    },
    { id: 'C2', status: 'met', evidence: { kind: 'check', name: 'typecheck' } },
  ],
};

const FAIL = {
  ...PASS,
  verdict: 'fail',
  findings: [
    ...PASS.findings,
    { severity: 'high', title: 'The error is swallowed', path: 'src/a.ts', axis: 'defects' },
  ],
  criteria: [
    ...PASS.criteria,
    { id: 'C3', status: 'not_met', note: 'The notice is never shown.' },
    { id: 'C4', status: 'unverified', note: 'Only a running deployment shows it.' },
  ],
  checklist: [{ item: 'The log names the thread', met: true }],
};

const contentOf = (answer: typeof PASS | typeof FAIL) =>
  `\`\`\`json\n${JSON.stringify(answer, null, 2)}\n\`\`\``;

const meta = {
  title: 'Thread/ReviewAnswerCard',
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

/** The end of a factory reviewer's thread: its verdict instead of the json. */
export const Passed: StoryObj<typeof meta> = { args: { content: contentOf(PASS) } };

export const Failed: StoryObj<typeof meta> = { args: { content: contentOf(FAIL) } };
