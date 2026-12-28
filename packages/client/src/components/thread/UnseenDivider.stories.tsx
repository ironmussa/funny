import type { Meta, StoryObj } from '@storybook/react-vite';

import '@/i18n/config';

import { UnseenDivider } from './UnseenDivider';

const meta = {
  title: 'Thread/UnseenDivider',
  component: UnseenDivider,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof UnseenDivider>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Between what the user had read and what was written while they were away. */
export const BetweenMessages: Story = {
  render: () => (
    <div className="flex w-[640px] flex-col gap-2 text-sm">
      <p className="px-3">The tests of the parser pass. I am moving on to the lexer.</p>
      <UnseenDivider />
      <p className="px-3">The lexer is done too: 48 tests pass and nothing else changed.</p>
    </div>
  ),
};

/** In a narrow grid column. */
export const Narrow: Story = {
  render: () => (
    <div className="w-60">
      <UnseenDivider />
    </div>
  ),
};
