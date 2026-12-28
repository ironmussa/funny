import type { Meta, StoryObj } from '@storybook/react-vite';

import { PhoneProblems } from '@/components/device-panel/PhoneProblems';
import { cn } from '@/lib/utils';

const meta = {
  title: 'Components/PhoneProblems',
  component: PhoneProblems,
  parameters: { layout: 'centered' },
  args: { inset: true, problems: [] },
  decorators: [
    (Story, { parameters }) => (
      <div className={cn('bg-background text-foreground w-96 border', parameters.themeClass)}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PhoneProblems>;

export default meta;
type Story = StoryObj<typeof meta>;

const usb = { serial: 'R58M12345AB', transport: 'usb' } as const;
const wifi = { serial: '192.168.1.5:41235', transport: 'wifi' } as const;

export const PromptNotAccepted: Story = {
  args: { problems: [{ ...usb, problem: 'unauthorized' }] },
};

export const NoUsbPermission: Story = {
  args: { problems: [{ ...usb, problem: 'no-permissions' }] },
};

export const Offline: Story = { args: { problems: [{ ...wifi, problem: 'offline' }] } };

export const Other: Story = { args: { problems: [{ ...usb, problem: 'other' }] } };

export const SeveralInDark: Story = {
  args: {
    problems: [
      { ...usb, problem: 'unauthorized' },
      { ...wifi, problem: 'offline' },
    ],
  },
  parameters: { themeClass: 'dark theme-one-dark' },
};
