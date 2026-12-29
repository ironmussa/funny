/**
 * @domain subdomain: Workflow Runs
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * What a workflow run asks of its owner's runner (openspec
 * durable-workflow-runs, D5), always as the owner and never on another runner.
 * A refusal says whether the runner took the request, since a step may be
 * asked for again only when it did not.
 */
import {
  WORKFLOW_STEP_UNKNOWN,
  workflowStepAnswer,
  type WorkflowStepAction,
  type WorkflowStepAnswer,
} from '@funny/shared/contracts/workflow-steps';
import { parseStoredJson } from '@funny/shared/json-validation';
import { workflowBundleSchema } from '@funny/workflows';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import type { CreationPayload } from '../../modules/threads/index.js';
import { requestRunner, RUNNER_UNAVAILABLE_PREFIX, runnerErrorText } from '../runner-request.js';
import { startThreadOnRunner, type RunnerPorts } from '../runner-thread-launcher.js';
import { postThreadFollowUp } from '../thread-follow-ups.js';

export interface RunnerRefusal {
  /**
   * `away`: not reached, so nothing happened. `unsure`: it may have taken the
   * request before the connection failed. `refused`: it answered no.
   */
  kind: 'away' | 'unsure' | 'refused';
  message: string;
}

type Answer<T> = Promise<Result<T, RunnerRefusal>>;

/** What the runner of a thread says of a workflow in its checkout. */
const bundleAnswer = z.discriminatedUnion('state', [
  z.object({ state: z.literal('preparing') }),
  z.object({
    state: z.literal('ready'),
    bundle: workflowBundleSchema,
    /** The workflow's file, to name it to its owner. */
    filePath: z.string(),
  }),
]);

type BundleAnswer = z.infer<typeof bundleAnswer>;

const RUNNER_TOO_OLD =
  'Your runner does not run workflows this way yet. Update it, then start the workflow again.';

export interface RunnerGateway {
  /** The workflow `name` as the thread's checkout has it, or that its worktree is being made. */
  readBundle(userId: string, threadId: string, name: string): Answer<BundleAnswer>;
  createThread(userId: string, body: CreationPayload): Answer<void>;
  followUp(userId: string, threadId: string, content: string): Answer<void>;
  stopThread(userId: string, threadId: string): Answer<void>;
  startStep(
    userId: string,
    threadId: string,
    key: string,
    action: WorkflowStepAction,
  ): Answer<WorkflowStepAnswer>;
  /** Null: the runner does not know the step. */
  readStep(userId: string, threadId: string, key: string): Answer<WorkflowStepAnswer | null>;
  stopStep(userId: string, threadId: string, key: string): Answer<void>;
}

const refusal = (kind: RunnerRefusal['kind'], message: string): RunnerRefusal => ({
  kind,
  message,
});

const codedError = z.object({ code: z.string() });

export function createRunnerGateway(ports: RunnerPorts): RunnerGateway {
  /** One request about the thread: its status and body, once the runner answered. */
  const ask = async <Body>(
    userId: string,
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body: Body | null,
  ) => {
    const sent = await requestRunner(ports, userId, method, path, body);
    return sent.mapErr((message) =>
      refusal(message.startsWith(RUNNER_UNAVAILABLE_PREFIX) ? 'away' : 'unsure', message),
    );
  };
  const refused = (reply: { status: number; body: string | null }) =>
    refusal(
      // The proxy of a runner that restarts answers 502 and 503 for it.
      reply.status >= 502 ? 'unsure' : 'refused',
      runnerErrorText(reply.body) ?? `the runner answered ${reply.status}`,
    );
  const stepPath = (threadId: string, key?: string) =>
    `/api/threads/${threadId}/workflow-steps${key === undefined ? '' : `/${encodeURIComponent(key)}`}`;
  const readAnswer = (body: string | null): Result<WorkflowStepAnswer, RunnerRefusal> => {
    const parsed = parseStoredJson(workflowStepAnswer, body ?? '', 'workflow step');
    return parsed.ok ? ok(parsed.value) : err(refusal('refused', parsed.error));
  };

  return {
    async readBundle(userId, threadId, name) {
      const path = `/api/threads/${threadId}/workflow-bundle`;
      const sent = await ask(userId, 'POST', path, { name });
      return sent.andThen((reply): Result<BundleAnswer, RunnerRefusal> => {
        // A route the runner does not have answers no error of ours.
        if (reply.status === 404 && runnerErrorText(reply.body) === null) {
          return err(refusal('refused', RUNNER_TOO_OLD));
        }
        if (reply.status >= 400) return err(refused(reply));
        const parsed = parseStoredJson(bundleAnswer, reply.body ?? '', 'workflow bundle');
        return parsed.ok ? ok(parsed.value) : err(refusal('refused', parsed.error));
      });
    },

    async createThread(userId, body) {
      const started = await startThreadOnRunner({ userId, body }, ports);
      if (started.isOk()) return ok(undefined);
      const { kind, status, message } = started.error;
      if (kind === 'runner-unavailable') return err(refusal('away', message));
      return err(refusal(status >= 502 ? 'unsure' : 'refused', message));
    },

    async followUp(userId, threadId, content) {
      const sent = await postThreadFollowUp(ports, userId, threadId, { content }, null);
      return sent.mapErr((e) => refusal(e.answered ? 'refused' : 'away', e.message));
    },

    async stopThread(userId, threadId) {
      const sent = await ask(userId, 'POST', `/api/threads/${threadId}/stop`, null);
      return sent.andThen((reply) => (reply.status < 400 ? ok(undefined) : err(refused(reply))));
    },

    async startStep(userId, threadId, key, action) {
      const sent = await ask(userId, 'POST', stepPath(threadId), { key, action });
      return sent.andThen((reply) =>
        reply.status < 400 ? readAnswer(reply.body) : err(refused(reply)),
      );
    },

    async readStep(userId, threadId, key) {
      const sent = await ask(userId, 'GET', stepPath(threadId, key), null);
      return sent.andThen((reply): Result<WorkflowStepAnswer | null, RunnerRefusal> => {
        if (reply.status < 400) return readAnswer(reply.body);
        const coded = parseStoredJson(codedError, reply.body ?? '', 'workflow step');
        return coded.ok && coded.value.code === WORKFLOW_STEP_UNKNOWN
          ? ok(null)
          : err(refused(reply));
      });
    },

    async stopStep(userId, threadId, key) {
      const sent = await ask(userId, 'DELETE', stepPath(threadId, key), null);
      return sent.map(() => undefined);
    },
  };
}
