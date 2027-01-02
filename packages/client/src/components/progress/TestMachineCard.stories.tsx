import type { TestMachine } from '@funny/shared/test-progress';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useTranslation } from 'react-i18next';

import '@/i18n/config';

import { TestMachineCard } from './TestMachineCard';

const NOW = 100_000;

function Card({ machine }: { machine: TestMachine }) {
  const { t } = useTranslation();
  return (
    <div className="w-lg max-w-full text-xs">
      <TestMachineCard suite="@funny/client" machine={machine} now={NOW} t={t} />
    </div>
  );
}

const meta = {
  title: 'Progress/TestMachineCard',
  component: Card,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof Card>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The machine is made; the files are on their way. */
export const SendingFiles: Story = {
  args: {
    machine: {
      provider: 'InstaBox',
      steps: [
        { id: 'machine', startedAt: 78_000, durationMs: 14_000 },
        { id: 'files', startedAt: 92_000 },
      ],
    },
  },
};

export const RunningTests: Story = {
  args: {
    machine: {
      provider: 'InstaBox',
      steps: [
        { id: 'machine', startedAt: 40_000, durationMs: 14_000 },
        { id: 'files', startedAt: 54_000, durationMs: 11_000 },
        { id: 'tests', startedAt: 65_000 },
      ],
    },
  },
};

/** The run went on on this computer. */
export const Unavailable: Story = {
  args: {
    machine: {
      provider: 'InstaBox',
      unavailable: true,
      steps: [
        { id: 'machine', startedAt: 40_000, durationMs: 31_000 },
        { id: 'delete', startedAt: 71_000, durationMs: 1_000 },
      ],
    },
  },
};
