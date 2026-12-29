import type { Meta, StoryObj } from '@storybook/react-vite';

import '@/i18n/config';

import { AutoResumeMarker } from './AutoResumeMarker';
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

/** Beside the other divider of a conversation: a turn resumed after the runner restarted. */
export const WithResumedTurn: Story = {
  render: () => (
    <div className="flex w-[640px] flex-col gap-2 text-sm">
      <p className="px-3">I am moving on to the lexer.</p>
      <AutoResumeMarker timestamp="2026-11-17T22:07:00.000Z" />
      <p className="px-3">The lexer is done: 48 tests pass.</p>
      <UnseenDivider />
      <p className="px-3">I also updated the guide.</p>
    </div>
  ),
};

/** The user pressed Continue after the task stopped. */
export const WithContinuedTurn: Story = {
  render: () => (
    <div className="flex w-[640px] flex-col gap-2 text-sm">
      <p className="px-3">I am moving on to the lexer.</p>
      <AutoResumeMarker byUser timestamp="2026-11-17T22:07:00.000Z" />
      <p className="px-3">The lexer is done: 48 tests pass.</p>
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
