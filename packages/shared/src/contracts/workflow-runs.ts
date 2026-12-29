/**
 * Stored workflow runs (openspec durable-workflow-runs, D10): the inputs of the
 * `workflowRuns` tRPC procedures, and a run as its owner reads it.
 */

import { z } from 'zod';

import type { WorkflowNodeRunStatus } from '../types/workflows.js';
import type { WorkflowRunState } from '../workflow-run-machine.js';

/** Longest comment or reason with an answer, in characters. */
const ANSWER_MAX_LENGTH = 10_000;

const threadId = z.string().min(1);
const runId = z.string().min(1);

/** `id` is the thread's: the procedure authorizes the thread first. */
export const startWorkflowRunInput = z
  .object({
    id: threadId,
    name: z.string().min(1),
    /** The definition its owner was shown (`WorkflowSummary.digest`): another one does not run. */
    digest: z.string().min(1),
    /** What to work on; the thread's own prompt when absent. */
    prompt: z.string().optional(),
    inputs: z.record(z.string(), z.json()).optional(),
  })
  .strict();

export type StartWorkflowRunInput = z.input<typeof startWorkflowRunInput>;

/** `id` is the run's. */
export const answerWorkflowApprovalInput = z
  .object({
    id: runId,
    approvalId: z.string().min(1),
    decision: z.enum(['approved', 'rejected']),
    /** The comment of an approval, or why it was rejected. */
    text: z.string().max(ANSWER_MAX_LENGTH).optional(),
  })
  .strict();

export type AnswerWorkflowApprovalInput = z.input<typeof answerWorkflowApprovalInput>;

export type StartWorkflowRunResult =
  | { state: 'started'; runId: string }
  /** The thread's worktree is being made: ask again shortly. */
  | { state: 'preparing' };

/** The `code` of a start or resume refused because the thread has a working run. */
export const WORKFLOW_RUN_WORKING = 'workflow-run-working';
/** The `code` of an answer to an approval that is not open any more. */
export const WORKFLOW_APPROVAL_ANSWERED = 'workflow-approval-answered';

/** A question of a working run, open until its owner answers it. Times are epoch ms. */
export interface WorkflowApproval {
  id: string;
  runId: string;
  /** The step that asks, as `WorkflowRunStep.id`. */
  nodeId: string;
  message: string;
  captureResponse: boolean;
  deadline: number | null;
  createdAt: number;
  threadId: string;
  projectId: string;
  workflowName: string;
}

export interface WorkflowRunSummary {
  id: string;
  threadId: string;
  threadTitle: string;
  projectId: string;
  workflowName: string;
  status: WorkflowRunState;
  /** The step that started last. */
  currentStep: string | null;
  /** `runner`: a step waits for the owner's runner to connect. */
  waitReason: 'runner' | null;
  error: string | null;
  createdAt: number;
  endedAt: number | null;
  /** What it asks its owner now. */
  approvals: WorkflowApproval[];
}

export interface WorkflowRunStep {
  /** The node's id; below a step that calls a workflow, `<step>/<call>/<node>`. */
  id: string;
  /** The node's id in its own workflow. */
  name: string;
  /** 0 for the run's own steps, 1 for those of a workflow it calls, and so on. */
  depth: number;
  /** The step's action, e.g. `spawn_agent`. */
  action: string;
  status: WorkflowNodeRunStatus;
  /** How often a loop reached it, when more than once. */
  visits: number;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  /** The end of what it answered. */
  output: string | null;
  /** The agent threads it started, the last one last. */
  threadIds: string[];
}

export interface WorkflowRunDetail extends WorkflowRunSummary {
  steps: WorkflowRunStep[];
}
