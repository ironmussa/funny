import type { FactoryMergeCheck } from '@funny/shared/contracts/factory-outcomes';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';

import { buildFactoryRun } from '@/data/factory/testing';

import { RunMergeCheck } from './RunMergeCheck';

const meta = {
  title: 'Factory/RunMergeCheck',
  component: RunMergeCheck,
} satisfies Meta<typeof RunMergeCheck>;

export default meta;
type Story = StoryObj<typeof meta>;

const BASE: FactoryMergeCheck = {
  state: 'watching',
  mergedAt: '2026-12-01T10:00:00.000Z',
  watchUntil: '2026-12-15T10:00:00.000Z',
  signal: null,
  signalRef: null,
  signalAt: null,
};

const runWith = (mergeCheck: FactoryMergeCheck) => ({
  ...buildFactoryRun({ prUrl: 'https://github.com/o/r/pull/34', mergeCheck }),
  projectId: 'p1',
});

export const Watching: Story = {
  args: { run: runWith(BASE) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId('factory-run-detail-durability')).toHaveTextContent(
      'Watched until',
    );
  },
};

export const Held: Story = {
  args: { run: runWith({ ...BASE, state: 'held' }) },
};

export const Reopened: Story = {
  args: {
    run: runWith({
      ...BASE,
      state: 'regressed',
      signal: 'reopened',
      signalRef: '33',
      signalAt: '2026-12-03T10:00:00.000Z',
    }),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId('factory-run-detail-durability-link')).toHaveAttribute(
      'href',
      'https://github.com/o/r/issues/33',
    );
  },
};

export const Reverted: Story = {
  args: {
    run: runWith({
      ...BASE,
      state: 'regressed',
      signal: 'reverted',
      signalRef: 'abc1234def5678',
      signalAt: '2026-12-04T10:00:00.000Z',
    }),
  },
};

export const FollowUp: Story = {
  args: {
    run: runWith({
      ...BASE,
      state: 'regressed',
      signal: 'follow_up',
      signalRef: '50',
      signalAt: '2026-12-06T10:00:00.000Z',
    }),
  },
};
