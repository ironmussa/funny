import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';

import { DeviceReservationsSection } from '@/components/device-panel/DeviceReservationsSection';
import { cn } from '@/lib/utils';

const since = Date.parse('2026-12-26T12:00:00Z');

const meta = {
  title: 'Components/DeviceReservations',
  component: DeviceReservationsSection,
  parameters: { layout: 'centered' },
  args: {
    onChanged: () => {},
    reservations: {
      limit: 2,
      running: 2,
      leases: [
        {
          serial: 'emulator-5554',
          avd: 'dvb_test',
          state: 'ready',
          since,
          startedForAgent: true,
          threadId: 't1',
          title: 'Pause menu does not stop the music',
        },
        {
          serial: 'emulator-5556',
          avd: 'dvb_test',
          state: 'starting',
          since,
          startedForAgent: true,
          threadId: 't2',
          title: 'Level 3 crashes on rotation after watching an advertisement',
        },
      ],
      line: [
        { threadId: 't3', title: 'Check the new onboarding', avd: 'dvb_test', since },
        { threadId: 't4', title: 'Purchase button', avd: 'dvb_test', since },
      ],
    },
  },
  decorators: [
    (Story, { parameters }) => (
      <MemoryRouter>
        <div className={cn('bg-background text-foreground w-96 border', parameters.themeClass)}>
          <Story />
        </div>
      </MemoryRouter>
    ),
  ],
} satisfies Meta<typeof DeviceReservationsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

export const HeldAndWaiting: Story = {};

export const Dark: Story = { parameters: { themeClass: 'dark theme-one-dark' } };
