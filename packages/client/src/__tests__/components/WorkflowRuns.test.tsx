/**
 * Stored workflow runs as their owner sees them (openspec
 * durable-workflow-runs): the list, one run, and what it asks.
 */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import type { WorkflowRunDetail } from '@funny/shared/contracts/workflow-runs';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

const runsApi = {
  list: vi.fn(),
  approvals: vi.fn(),
  answer: vi.fn(),
  cancel: vi.fn(),
  resume: vi.fn(),
};
mock.module('@/lib/api/workflow-runs', () => ({ workflowRunsApi: runsApi }));
const toast = { warning: vi.fn(), error: vi.fn() };
mock.module('@/components/ui/toast', () => ({ toast }));

import { PipelineApprovalDialog } from '@/components/PipelineApprovalDialog';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ThreadWorkflowApprovals } from '@/components/workflows/WorkflowApprovalCard';
import { WorkflowRunList } from '@/components/workflows/WorkflowRunList';
import { WorkflowRunPanel } from '@/components/workflows/WorkflowRunPanel';
import { applyApprovalRequested } from '@/data/approvals/store';
import {
  buildWorkflowApproval,
  buildWorkflowRun,
  buildWorkflowStep,
  seedWorkflowApprovals,
  seedWorkflowRuns,
} from '@/data/workflow-runs/testing';

import { renderWithProviders } from '../helpers/render';

const approval = buildWorkflowApproval();
const show = (ui: React.ReactElement) =>
  renderWithProviders(<TooltipProvider>{ui}</TooltipProvider>);
const showRun = (run: WorkflowRunDetail) =>
  show(<WorkflowRunPanel run={run} failed={false} onClose={() => {}} />);

beforeEach(() => {
  for (const fn of [...Object.values(runsApi), ...Object.values(toast)]) fn.mockReset();
  runsApi.list.mockReturnValue(okAsync([]));
  runsApi.approvals.mockReturnValue(okAsync([]));
});

describe('the run list', () => {
  test('shows each state, and opens a run', async () => {
    seedWorkflowRuns('p1', [
      buildWorkflowRun({ id: 'asks', approvals: [approval] }),
      buildWorkflowRun({ id: 'away', waitReason: 'runner', currentStep: 'test' }),
      buildWorkflowRun({ id: 'works' }),
      buildWorkflowRun({ id: 'failed', status: 'failed' }),
    ]);
    const onOpen = vi.fn();
    show(<WorkflowRunList projectId="p1" shownRunId="works" onOpen={onOpen} />);
    const states = ['asks', 'away', 'works', 'failed'].map((id) =>
      screen.getByTestId(`workflow-run-state-${id}`).getAttribute('data-state'),
    );
    expect(states).toEqual(['asks', 'runner', 'running', 'failed']);
    expect(screen.getByTestId('workflow-run-away')).toHaveTextContent('test');
    expect(screen.getByTestId('workflow-run-works')).toHaveAttribute('aria-current', 'true');
    fireEvent.click(screen.getByTestId('workflow-run-failed'));
    expect(onOpen).toHaveBeenCalledWith('failed');
  });
});

describe('one run', () => {
  test('shows its steps, their agents and errors', () => {
    showRun(
      buildWorkflowRun({
        status: 'failed',
        error: 'Step "test" failed',
        steps: [
          buildWorkflowStep({ status: 'completed', output: 'all written', threadIds: ['a1'] }),
          buildWorkflowStep({ id: 'test', name: 'test', status: 'failed', error: 'exit code 1' }),
        ],
      }),
    );
    expect(screen.getByTestId('workflow-run-error')).toHaveTextContent('Step "test" failed');
    expect(screen.getByTestId('workflow-run-step-write')).toHaveTextContent('all written');
    expect(screen.getByTestId('workflow-run-step-thread-a1')).toHaveAttribute(
      'href',
      expect.stringContaining('a1'),
    );
    expect(screen.getByTestId('workflow-run-step-test')).toHaveTextContent('exit code 1');
  });

  test('a failed run is resumed; an ended one offers nothing', async () => {
    runsApi.resume.mockReturnValue(okAsync({ ok: true }));
    const { unmount } = showRun(buildWorkflowRun({ status: 'failed' }));
    await act(async () => fireEvent.click(screen.getByTestId('workflow-run-resume')));
    expect(runsApi.resume).toHaveBeenCalledWith('r1');
    unmount();
    showRun(buildWorkflowRun({ status: 'completed' }));
    expect(screen.queryByTestId('workflow-run-resume')).toBeNull();
    expect(screen.queryByTestId('workflow-run-cancel')).toBeNull();
  });

  test('a working run is cancelled once confirmed', async () => {
    runsApi.cancel.mockReturnValue(okAsync({ ok: true }));
    showRun(buildWorkflowRun());
    fireEvent.click(screen.getByTestId('workflow-run-cancel'));
    expect(runsApi.cancel).not.toHaveBeenCalled();
    const confirm = screen.getByRole('alertdialog').querySelectorAll('button');
    await act(async () => fireEvent.click(confirm[confirm.length - 1]!));
    expect(runsApi.cancel).toHaveBeenCalledWith('r1');
  });
});

describe('what a run asks', () => {
  test("a stored run asks in its thread, the runner's own pipelines in the dialog", () => {
    seedWorkflowApprovals([approval, buildWorkflowApproval({ id: 'ap2', threadId: 't2' })]);
    applyApprovalRequested({
      approvalId: 'live',
      gateId: 'gate',
      threadId: 't1',
      message: 'From the runner',
      requestedAt: '2026-12-28T10:00:00Z',
    } as Parameters<typeof applyApprovalRequested>[0]);
    show(
      <>
        <ThreadWorkflowApprovals threadId="t1" />
        <PipelineApprovalDialog />
      </>,
    );
    expect(screen.getByTestId('workflow-approval-ap1')).toHaveTextContent('Ship it?');
    expect(screen.queryByTestId('workflow-approval-ap2')).toBeNull();
    expect(screen.getByTestId('pipeline-approval-gate')).toHaveTextContent('From the runner');
  });

  test('rejecting needs a reason, and sends it', async () => {
    runsApi.answer.mockReturnValue(okAsync({ ok: true }));
    showRun(buildWorkflowRun({ approvals: [approval] }));
    const reject = screen.getByTestId('pipeline-approval-reject');
    expect(reject).toBeDisabled();
    fireEvent.change(screen.getByTestId('pipeline-approval-reason'), {
      target: { value: 'Not today' },
    });
    await act(async () => fireEvent.click(reject));
    expect(runsApi.answer).toHaveBeenCalledWith({
      id: 'r1',
      approvalId: 'ap1',
      decision: 'rejected',
      text: 'Not today',
    });
  });

  test('a second answer says how it was answered, and the card goes', async () => {
    seedWorkflowApprovals([approval]);
    runsApi.answer.mockReturnValue(
      errAsync({
        type: 'CONFLICT',
        message: 'This was already approved.',
        code: 'workflow-approval-answered',
      }),
    );
    show(<ThreadWorkflowApprovals threadId="t1" />);
    await act(async () => fireEvent.click(screen.getByTestId('pipeline-approval-approve')));
    expect(toast.warning).toHaveBeenCalledWith('This was already approved.');
    await waitFor(() => expect(screen.queryByTestId('workflow-approval-ap1')).toBeNull());
  });
});
