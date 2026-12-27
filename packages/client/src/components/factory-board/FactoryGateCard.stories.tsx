import type { FactoryGateAnswer } from '@funny/shared/contracts/factory-gates';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';

import { FactoryGateCard } from '@/components/factory-board/FactoryGateCard';

const meta = {
  title: 'Factory/FactoryGateCard',
  component: FactoryGateCard,
} satisfies Meta<typeof FactoryGateCard>;

export default meta;
type Story = StoryObj<typeof meta>;

const OPEN_GATE: FactoryGateAnswer = {
  id: 'g1',
  runId: 'r1',
  stepId: 'confirm_migrations',
  visit: '1',
  message: 'This PR touches database migrations. Confirm before merging.',
  state: 'open',
  headSha: 'abcdef1234567890',
  answeredBy: null,
  comment: null,
  openedAt: '2026-12-10T10:00:00.000Z',
  expiresAt: null,
  answeredAt: null,
};

export const Open: Story = {
  args: {
    gate: OPEN_GATE,
    prUrl: 'https://github.com/acme/app/pull/12',
    onAnswer: () => {},
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId('factory-gate-approve')).toBeInTheDocument();
  },
};

export const Approved: Story = {
  args: {
    gate: { ...OPEN_GATE, state: 'approved', answeredBy: 'alice', comment: 'Looks safe' },
    prUrl: 'https://github.com/acme/app/pull/12',
    onAnswer: () => {},
  },
};
