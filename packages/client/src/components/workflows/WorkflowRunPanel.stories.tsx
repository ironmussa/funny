import type { WorkflowRunDetail } from '@funny/shared/contracts/workflow-runs';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';

import '@/i18n/config';
import {
  buildWorkflowApproval,
  buildWorkflowRun,
  buildWorkflowStep,
  seedWorkflowRuns,
} from '@/data/workflow-runs/testing';

import { WorkflowRunList } from './WorkflowRunList';
import { WorkflowRunPanel } from './WorkflowRunPanel';

const START = Date.parse('2026-12-28T10:00:00Z');

const plan = buildWorkflowStep({
  id: 'plan',
  name: 'plan',
  status: 'completed',
  visits: 1,
  startedAt: START,
  finishedAt: START + 62_000,
  output: '{\n  "summary": "Add an export button to the report page"\n}',
  threadIds: ['agent-1'],
});
const review = [
  buildWorkflowStep({ id: 'review', name: 'review', action: 'pipeline', status: 'completed' }),
  buildWorkflowStep({
    id: 'review/1/read',
    name: 'read',
    depth: 1,
    status: 'completed',
    visits: 2,
    startedAt: START,
    finishedAt: START + 31_000,
    threadIds: ['agent-2', 'agent-3'],
  }),
];
const confirm = (over = {}) =>
  buildWorkflowStep({ id: 'confirm', name: 'confirm', action: 'approval', ...over });
const ship = (over = {}) =>
  buildWorkflowStep({ id: 'ship', name: 'ship', action: 'run_command', ...over });

const RUNS = {
  working: buildWorkflowRun({
    id: 'working',
    currentStep: 'review',
    steps: [plan, { ...review[0]!, status: 'running' }, confirm(), ship()],
  }),
  waiting: buildWorkflowRun({
    id: 'waiting',
    currentStep: 'confirm',
    approvals: [
      buildWorkflowApproval({
        runId: 'waiting',
        message: 'The change is ready. Ship it?',
        captureResponse: true,
        deadline: START + 86_400_000,
      }),
    ],
    steps: [plan, ...review, confirm({ status: 'waiting_approval' }), ship()],
  }),
  failed: buildWorkflowRun({
    id: 'failed',
    status: 'failed',
    error: 'Step "ship" failed: exit code 1',
    steps: [
      plan,
      ...review,
      confirm({ status: 'completed' }),
      ship({ status: 'failed', error: 'exit code 1' }),
    ],
  }),
  ended: buildWorkflowRun({
    id: 'ended',
    status: 'completed',
    steps: [plan, ...review, confirm({ status: 'completed' }), ship({ status: 'completed' })],
  }),
};

const Panel = ({ run }: { run: WorkflowRunDetail }) => (
  <div className="w-[360px]">
    <WorkflowRunPanel run={run} failed={false} onClose={() => {}} />
  </div>
);

const meta = {
  title: 'Workflows/WorkflowRun',
  component: Panel,
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <MemoryRouter>
        <Story />
      </MemoryRouter>
    ),
  ],
} satisfies Meta<typeof Panel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Working: Story = { args: { run: RUNS.working } };
/** It waits for its owner, with an optional comment and a deadline. */
export const Waiting: Story = { args: { run: RUNS.waiting } };
export const Failed: Story = { args: { run: RUNS.failed } };
export const Ended: Story = { args: { run: RUNS.ended } };

/** The four as the sidebar lists them. */
export const List: Story = {
  args: { run: RUNS.working },
  render: () => {
    seedWorkflowRuns('p1', [RUNS.waiting, RUNS.working, RUNS.failed, RUNS.ended]);
    return (
      <div className="flex h-96 w-72">
        <WorkflowRunList projectId="p1" shownRunId="failed" onOpen={() => {}} />
      </div>
    );
  },
};
