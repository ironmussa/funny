/**
 * Stored workflow runs (openspec durable-workflow-runs, D10), for the
 * `workflowRuns` tRPC router. A run is its thread owner's only: the procedures
 * asked `authorizeAccess`, or own the thread, before anything else here.
 */

import { failure, type ApiFailure, type WorkflowRunsPort } from '@funny/api';
import { err, ok, type Result } from 'neverthrow';

import { repos } from '../../db/repos.js';
import {
  approvalView,
  getRun,
  openApprovalsOf,
  runDetail,
  runSummaries,
  workflowRunControl,
  type RunControl,
  type RunRefusal,
} from '../../services/workflow-runs/index.js';

const DONE = { ok: true as const };

const refused = ({ status, message, code }: RunRefusal): ApiFailure =>
  code === undefined ? failure(status, message) : { status, message, code };

/** Do `work` with the driver and what it is about, both found again: they may have gone. */
async function withRun<T>(
  runId: string,
  work: (
    control: RunControl,
    run: NonNullable<Awaited<ReturnType<typeof getRun>>>,
  ) => Promise<Result<T, RunRefusal>>,
): Promise<Result<T, ApiFailure>> {
  const run = await getRun(runId);
  if (!run) return err(failure(404, 'Run not found'));
  return withControl((control) => work(control, run));
}

async function withControl<T>(
  work: (control: RunControl) => Promise<Result<T, RunRefusal>>,
): Promise<Result<T, ApiFailure>> {
  const control = workflowRunControl();
  if (!control) return err(failure(503, 'The server is starting. Try again in a moment.'));
  return (await work(control)).mapErr(refused);
}

export const workflowRunsPort: WorkflowRunsPort = {
  async authorizeAccess(userId, id) {
    const run = await getRun(id);
    return run?.userId === userId ? null : failure(404, 'Run not found');
  },

  list: async (userId, projectId) => ok(await runSummaries(projectId, userId)),

  approvals: async (userId) => ok((await openApprovalsOf(userId)).map(approvalView)),

  async get(id) {
    const run = await getRun(id);
    if (!run) return err(failure(404, 'Run not found'));
    const thread = await repos.threads().getThread(run.threadId);
    return ok(await runDetail({ ...run, threadTitle: thread?.title ?? '' }));
  },

  async start(threadId, request) {
    const thread = await repos.threads().getThread(threadId);
    if (!thread) return err(failure(404, 'Thread not found'));
    return withControl((control) => control.start(thread, request));
  },

  cancel: async (id) => (await withRun(id, (control, run) => control.cancel(run))).map(() => DONE),

  async resume(id) {
    const resumed = await withRun(id, async (control, run) => {
      const thread = await repos.threads().getThread(run.threadId);
      return thread
        ? control.resume(run, thread)
        : err({ status: 404, message: 'The thread of this run no longer exists' });
    });
    return resumed.map(() => DONE);
  },

  answer: async (id, answer) =>
    (await withRun(id, (control, run) => control.answer(run, answer))).map(() => DONE),
};
