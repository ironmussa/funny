/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * What a run tells its owner's browser and the telemetry (openspec
 * durable-workflow-runs, D10): its steps' states, sent after they are stored,
 * one span per step, and the ends of runs.
 */
import type { ExecutionStatus } from '@funny/pipelines';
import type { WorkflowNodeRunStatus } from '@funny/shared';

import { log } from '../../lib/logger.js';
import { metric, startSpan } from '../../lib/telemetry.js';
import type { BrowserEvent } from '../runner-ports.js';
import type { RecordedStep } from './run-journal.js';
import type { WorkflowRunRow } from './run-store.js';

export type ToBrowser = (userId: string, event: BrowserEvent) => void;

type NamedRun = Pick<
  WorkflowRunRow,
  'id' | 'userId' | 'projectId' | 'threadId' | 'workflowName' | 'createdAt'
>;

const NAMESPACE = 'workflow-runs';

/** A stored execution status as the browser shows a node. */
export const NODE_STATUS: Record<ExecutionStatus, WorkflowNodeRunStatus> = {
  running: 'running',
  succeeded: 'completed',
  failed: 'failed',
  skipped: 'skipped',
  cancelled: 'cancelled',
};

/** Tell the owner's browser that the run is not as it last read it. */
export function runChanged(toBrowser: ToBrowser, run: NamedRun): void {
  toBrowser(run.userId, {
    type: 'workflow:run_changed',
    threadId: run.threadId,
    data: { runId: run.id, projectId: run.projectId },
  });
}

/** A run ended: its log line, metrics and event. */
export function runEnded(
  toBrowser: ToBrowser,
  run: NamedRun,
  outcome: 'completed' | 'failed' | 'cancelled',
  now: number,
  error?: string,
): void {
  const durationMs = now - run.createdAt;
  log[outcome === 'failed' ? 'warn' : 'info']('Workflow run ended', {
    namespace: NAMESPACE,
    runId: run.id,
    threadId: run.threadId,
    workflowName: run.workflowName,
    outcome,
    durationMs,
    ...(error !== undefined && { error }),
  });
  metric('workflow_run.ended', 1, { unit: '1', attributes: { outcome } });
  metric('workflow_run.duration', durationMs, { unit: 'ms', attributes: { outcome } });
  runChanged(toBrowser, run);
}

/** Reports the steps of a run this server drives. */
export function stepReporter(toBrowser: ToBrowser, run: NamedRun) {
  const spans = new Map<string, ReturnType<typeof startSpan>>();
  const showNode = (nodeId: string, status: WorkflowNodeRunStatus, message?: string) =>
    toBrowser(run.userId, {
      type: 'workflow:node_state',
      threadId: run.threadId,
      data: { runId: run.id, workflowName: run.workflowName, nodeId, status, message },
    });
  return {
    showNode,
    recorded({ nodeId, visit, attempt, status, error }: RecordedStep): void {
      showNode(nodeId, NODE_STATUS[status], error);
      const key = `${nodeId} ${visit}`;
      const span = spans.get(key);
      if (status === 'running') {
        if (span) return;
        spans.set(
          key,
          startSpan('workflow_run.step', {
            attributes: {
              'workflow_run.id': run.id,
              'workflow_run.workflow': run.workflowName,
              'workflow_run.node': nodeId,
              'workflow_run.visit': visit,
              'workflow_run.attempt': attempt,
            },
          }),
        );
        return;
      }
      if (!span) return;
      spans.delete(key);
      span.attributes['workflow_run.status'] = status;
      span.end(status === 'failed' ? 'error' : 'ok', error);
    },
  };
}
