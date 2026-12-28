import type { Meta, StoryObj } from '@storybook/react-vite';

import { KnownPhones } from '@/components/device-panel/KnownPhones';
import { cn } from '@/lib/utils';

const meta = {
  title: 'Components/KnownPhones',
  component: KnownPhones,
  parameters: { layout: 'centered' },
  args: {
    phones: [
      { id: 'R58M12345AB', model: 'Pixel_8', lastConnectedAt: 2, connected: false },
      { id: '2A281FDH200abc', model: null, lastConnectedAt: 1, connected: false },
    ],
    onConnected: () => {},
    onForgotten: () => {},
  },
  decorators: [
    (Story, { parameters }) => (
      <div className={cn('bg-background text-foreground w-96 border', parameters.themeClass)}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof KnownPhones>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Away: Story = {};

export const AwayDark: Story = { parameters: { themeClass: 'dark theme-one-dark' } };
