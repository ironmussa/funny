import type { PhoneHelperState } from '@funny/shared/phone-connect';
import type { Meta, StoryObj } from '@storybook/react-vite';

import { PhoneHelperNotice } from '@/components/device-panel/PhoneHelper';
import { cn } from '@/lib/utils';

const inState = (helper: PhoneHelperState) => ({
  phone: { id: 'HW1', model: 'Pixel_10', lastConnectedAt: 1, connected: true, helper },
});

const meta = {
  title: 'Components/PhoneHelperNotice',
  component: PhoneHelperNotice,
  parameters: { layout: 'centered' },
  args: { ...inState('unasked'), onAnswered: () => {} },
  decorators: [
    (Story, { parameters }) => (
      <div className={cn('bg-background text-foreground w-96 border', parameters.themeClass)}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PhoneHelperNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Unasked: Story = {};
export const UnaskedDark: Story = { parameters: { themeClass: 'dark theme-one-dark' } };
export const Installing: Story = { args: inState('installing') };
export const Failed: Story = { args: inState('failed') };
