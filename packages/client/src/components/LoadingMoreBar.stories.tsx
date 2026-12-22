import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';

import { LoadingMoreBar } from './LoadingMoreBar';

const meta = {
  title: 'Components/LoadingMoreBar',
  component: LoadingMoreBar,
  args: { loading: true, testId: 'loading-more' },
  render: (args) => (
    <div data-testid="scroller" className="h-60 w-80 overflow-y-auto rounded-md border">
      {args.edge === 'top' && <LoadingMoreBar {...args} />}
      {Array.from({ length: 20 }, (_, index) => (
        <div key={index} className="border-b px-3 py-2 text-sm">
          Row {index + 1}
        </div>
      ))}
      {args.edge !== 'top' && <LoadingMoreBar {...args} />}
    </div>
  ),
} satisfies Meta<typeof LoadingMoreBar>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Pinned to the bottom edge of the scroll area before the end is reached, and at the end. */
export const Bottom: Story = {
  play: async ({ canvasElement }) => {
    const scroller = within(canvasElement).getByTestId('scroller');
    const bar = within(canvasElement).getByTestId('loading-more');
    const gap = () =>
      Math.abs(scroller.getBoundingClientRect().bottom - bar.getBoundingClientRect().bottom);
    await expect(gap()).toBeLessThanOrEqual(1.5);
    scroller.scrollTop = scroller.scrollHeight;
    await expect(gap()).toBeLessThanOrEqual(1.5);
  },
};

/** Older messages of a conversation load above the ones shown. */
export const Top: Story = { args: { edge: 'top' } };
