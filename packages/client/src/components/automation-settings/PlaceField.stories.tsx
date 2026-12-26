import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';

import '@/i18n/config';

import { PlaceField } from './PlaceField';

const meta = {
  title: 'Settings/AutomationPlaceField',
  component: PlaceField,
  args: { runsIn: 'worktree', provider: 'claude', hasCheck: true, onChange: () => {} },
  render: function Render(args) {
    const [runsIn, setRunsIn] = useState(args.runsIn);
    return (
      <div className="w-lg p-6">
        <PlaceField {...args} runsIn={runsIn} onChange={setRunsIn} />
      </div>
    );
  },
} satisfies Meta<typeof PlaceField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Worktree: Story = {};

/** Says what each run costs, and that a trial still runs on the member's machine. */
export const Sandbox: Story = { args: { runsIn: 'sandbox' } };

/** A sandbox runs only Claude: it cannot be saved like this. */
export const UnsupportedProvider: Story = { args: { runsIn: 'sandbox', provider: 'codex' } };
