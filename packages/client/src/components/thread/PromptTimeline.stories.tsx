import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';

import { PromptTimeline } from './PromptTimeline';

const AT = '2026-03-13T10:00:00Z';

const meta: Meta<typeof PromptTimeline> = {
  title: 'Thread/PromptTimeline',
  component: PromptTimeline,
  decorators: [
    (Story) => (
      <MemoryRouter>
        {/* The timeline shows only in a wide thread. */}
        <div className="thread-container flex h-80 w-full justify-end">
          <Story />
        </div>
      </MemoryRouter>
    ),
  ],
};

export default meta;

/** Pointing at a prompt shows it as the conversation does, in the tooltip's text size. */
export const Default: StoryObj<typeof meta> = {
  args: {
    messages: [
      {
        id: 'm1',
        threadId: 't1',
        role: 'user',
        content:
          '## CI of PR #8\n\nI pushed a **fix** (`f672538`):\n\n- serve push\n- format\n\n```bash\nbun test --isolate\n```',
        timestamp: AT,
      },
      {
        id: 'm2',
        threadId: 't1',
        role: 'user',
        content: 'Then push the branch again',
        timestamp: AT,
      },
    ],
  },
};
