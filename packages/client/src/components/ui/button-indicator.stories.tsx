import type { Meta, StoryObj } from '@storybook/react-vite';
import { Activity, Download, Filter, Inbox, Upload } from 'lucide-react';
import { expect } from 'storybook/test';

import { TabToolbar } from '@/components/review-pane/TabToolbar';
import { Button } from '@/components/ui/button';
import { ButtonIndicator } from '@/components/ui/button-indicator';

const meta = {
  title: 'UI/ButtonIndicator',
  component: ButtonIndicator,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
} satisfies Meta<typeof ButtonIndicator>;

export default meta;
type Story = StoryObj<typeof meta>;

/** There is something: what, and how many, is in the button's tooltip. */
export const Dot: Story = {
  render: () => (
    <div className="flex gap-1">
      <Button variant="muted" size="icon-sm" className="relative" aria-label="Inbox">
        <Inbox className="icon-base" />
        <ButtonIndicator />
      </Button>
      <Button variant="pressed" size="icon-sm" className="relative" aria-label="One project">
        <Filter className="icon-base" />
        <ButtonIndicator color="#22c55e" />
      </Button>
      <Button variant="muted" size="icon-sm" className="relative" aria-label="Running">
        <Activity className="icon-base" />
        <ButtonIndicator tone="running" />
      </Button>
      <Button variant="muted" size="icon-sm" className="relative" aria-label="Failed">
        <Activity className="icon-base" />
        <ButtonIndicator tone="failed" />
      </Button>
    </div>
  ),
};

/**
 * How many there are, where the number matters. In a panel's toolbar, which
 * scrolls sideways: the count must not make it scroll up and down too.
 */
export const Count: Story = {
  render: () => (
    <TabToolbar data-testid="toolbar">
      <Button variant="muted" size="icon-xs" className="relative" aria-label="Pull 3">
        <Download className="icon-base" />
        <ButtonIndicator count={3} />
      </Button>
      <Button variant="muted" size="icon-xs" className="relative" aria-label="Push 43">
        <Upload className="icon-base" />
        <ButtonIndicator count={43} />
      </Button>
      <Button variant="muted" size="icon-xs" className="relative" aria-label="Push 250">
        <Upload className="icon-base" />
        <ButtonIndicator count={250} />
      </Button>
    </TabToolbar>
  ),
  play: async ({ canvas }) => {
    const toolbar = canvas.getByTestId('toolbar');
    await expect(toolbar.scrollHeight).toBeLessThanOrEqual(toolbar.clientHeight);
  },
};
