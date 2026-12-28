/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: domain-service
 * @domain layer: application
 *
 * A stored run as its owner reads it (openspec durable-workflow-runs, D10):
 * its steps in the order of its stored definition, those of the workflows it
 * calls below the step that calls them, each with the state of its last
 * execution.
 */
import type {
  WorkflowApproval,
  WorkflowRunDetail,
  WorkflowRunStep,
  WorkflowRunSummary,
} from '@funny/shared/contracts/workflow-runs';
import type { JsonValue } from '@funny/shared/json';
import { parseStoredJson } from '@funny/shared/json-validation';
import type { WorkflowNodeRunStatus } from '@funny/shared/types/workflows';
import {
  getWorkflowNodeAction,
  openWorkflowBundle,
  workflowBundleSchema,
  type ParsedNode,
  type ParsedWorkflow,
} from '@funny/workflows';
import { z } from 'zod';

import type { LoadedExecution } from '../workflow-engine/journal-repository.js';
import { openApprovalsOf, type AskedApproval } from './approval-store.js';
import { NODE_STATUS } from './run-events.js';
import { executionRepository } from './run-journal.js';
import { listRuns, type TitledWorkflowRun } from './run-store.js';
import { startedThreads } from './step-work.js';

/** Of a step's output, its end is shown. */
const OUTPUT_LENGTH = 4_000;

export function approvalView(approval: AskedApproval): WorkflowApproval {
  return { ...approval, captureResponse: approval.captureResponse === 1 };
}

function summaryOf(run: TitledWorkflowRun, approvals: WorkflowApproval[]): WorkflowRunSummary {
  const { status, waitReason, ...rest } = run;
  return {
    ...rest,
    // SAFETY: run-store writes only the states of the run machine.
    status: status as WorkflowRunSummary['status'],
    waitReason: waitReason === 'runner' ? 'runner' : null,
    approvals: approvals.filter(({ runId }) => runId === run.id),
  };
}

/** The user's runs in a project: those that ask something first, then the newest. */
export async function runSummaries(
  projectId: string,
  userId: string,
): Promise<WorkflowRunSummary[]> {
  const [runs, asked] = await Promise.all([listRuns(projectId, userId), openApprovalsOf(userId)]);
  const approvals = asked.map(approvalView);
  return runs
    .map((run) => summaryOf(run, approvals))
    .sort(
      (a, b) =>
        Number(b.approvals.length > 0) - Number(a.approvals.length > 0) ||
        b.createdAt - a.createdAt,
    );
}

/** One run with its steps. */
export async function runDetail(
  run: TitledWorkflowRun & { userId: string; definition: string },
): Promise<WorkflowRunDetail> {
  const { userId, definition, ...listed } = run;
  const [asked, executions] = await Promise.all([
    openApprovalsOf(userId),
    executionRepository.load(run.id),
  ]);
  const summary = summaryOf(listed, asked.map(approvalView));
  return { ...summary, steps: stepsOf(summary, definition, executions.unwrapOr([])) };
}

function stepsOf(
  run: WorkflowRunSummary,
  definition: string,
  executions: LoadedExecution[],
): WorkflowRunStep[] {
  const bundle = parseStoredJson(workflowBundleSchema, definition, 'workflow definition');
  const opened = bundle.ok ? openWorkflowBundle(bundle.value) : bundle;
  if (!opened.ok) return [];
  const workflows = new Map(opened.opened.ordered.map((workflow) => [workflow.name, workflow]));
  const byNode = new Map<string, LoadedExecution[]>();
  for (const execution of executions) {
    const known = byNode.get(execution.nodeId);
    if (known) known.push(execution);
    else byNode.set(execution.nodeId, [execution]);
  }

  const walk = (workflow: ParsedWorkflow, prefix: string, depth: number): WorkflowRunStep[] =>
    workflow.nodes.flatMap((node) => {
      const id = `${prefix}${node.id}`;
      const called = node.pipeline && workflows.get(node.pipeline.name);
      const calls = called
        ? callsBelow(byNode.keys(), id).flatMap((call) => walk(called, `${call}/`, depth + 1))
        : [];
      return [stepOf(run, node, { id, depth }, byNode.get(id) ?? []), ...calls];
    });
  return walk(opened.opened.workflow, '', 0);
}

/** The calls a step made, as the prefixes its workflow's steps are stored below. */
function callsBelow(storedIds: Iterable<string>, stepId: string): string[] {
  const calls = new Set<string>();
  for (const id of storedIds) {
    if (!id.startsWith(`${stepId}/`)) continue;
    calls.add(`${stepId}/${id.slice(stepId.length + 1).split('/')[0]}`);
  }
  return [...calls];
}

function stepOf(
  run: WorkflowRunSummary,
  node: ParsedNode,
  { id, depth }: { id: string; depth: number },
  executions: LoadedExecution[],
): WorkflowRunStep {
  const last = [...executions].sort((a, b) => a.startedAt - b.startedAt || a.attempt - b.attempt);
  const execution = last.at(-1);
  return {
    id,
    name: node.id,
    depth,
    action: getWorkflowNodeAction(node).type,
    status: statusOf(run, id, execution),
    visits: new Set(executions.map(({ visit }) => visit)).size,
    startedAt: beganAt(last),
    finishedAt: execution?.finishedAt ?? null,
    error: execution?.error ?? null,
    output: execution ? outputOf(execution.output, node.id) : null,
    threadIds: [...new Set(last.flatMap(({ data }) => startedThreads(data)))],
  };
}

/** When the last execution's work began: one that a restart cut goes on in the next. */
function beganAt(executions: LoadedExecution[]): number | null {
  let began: number | null = null;
  let goesOn = false;
  for (const { startedAt, status } of executions) {
    if (!goesOn) began = startedAt;
    goesOn = status === 'running' || status === 'cancelled';
  }
  return began;
}

function statusOf(
  run: WorkflowRunSummary,
  id: string,
  execution: LoadedExecution | undefined,
): WorkflowNodeRunStatus {
  if (run.approvals.some(({ nodeId }) => nodeId === id)) return 'waiting_approval';
  if (!execution) return 'pending';
  // An ended run takes no more writes, so a step it stopped can still read as working.
  if (execution.status === 'running' && run.status !== 'running') return 'cancelled';
  return NODE_STATUS[execution.status];
}

const storedOutputs = z.object({
  outputs: z.record(z.string(), z.object({ output: z.json().optional() })),
});

/** The end of what the step answered, from the context stored with it. */
function outputOf(context: LoadedExecution['output'], nodeId: string): string | null {
  const outputs = storedOutputs.safeParse(context).data?.outputs;
  const output = outputs?.[nodeId]?.output;
  if (output === undefined || output === null || output === '') return null;
  return textOf(output).slice(-OUTPUT_LENGTH);
}

const text = z.string();
const textOf = (value: JsonValue): string =>
  text.safeParse(value).data ?? JSON.stringify(value, null, 2);
