/**
 * What the server asks a runner to do for a workflow run in its thread's
 * checkout (`/api/threads/:id/workflow-steps`, openspec durable-workflow-runs,
 * D5): one action per key, started once however often it is asked for.
 */

import { z } from 'zod';

/** How long a command may run when its step says nothing, and at most. */
export const WORKFLOW_COMMAND_TIMEOUT_MS = 10 * 60_000;
const MAX_COMMAND_TIMEOUT_MS = 6 * 60 * 60_000;

const text = z.string().max(200_000);

/** An earlier start of this step may have done it already: what is there counts as its work. */
const again = z.boolean().optional();

export const workflowStepAction = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('command'),
    command: text.min(1),
    /** Relative to the checkout; the checkout itself when missing. */
    cwd: z.string().optional(),
    timeoutMs: z.number().int().positive().max(MAX_COMMAND_TIMEOUT_MS).optional(),
  }),
  z.object({
    kind: z.literal('commit'),
    message: text.min(1),
    files: z.array(z.string()).optional(),
    amend: z.boolean().optional(),
    noVerify: z.boolean().optional(),
    again,
  }),
  z.object({ kind: z.literal('push') }),
  z.object({
    kind: z.literal('pull-request'),
    title: text.min(1),
    body: text.optional(),
    base: z.string().optional(),
    draft: z.boolean().optional(),
    again,
  }),
]);

export type WorkflowStepAction = z.output<typeof workflowStepAction>;

export const workflowStepStart = z.object({
  /** Names the attempt of the step: the same key is the same execution. */
  key: z.string().min(1).max(500),
  action: workflowStepAction,
});

const workflowStepResult = z.object({
  ok: z.boolean(),
  output: z.string().optional(),
  error: z.string().optional(),
  /** The commit a `commit` step made. */
  sha: z.string().optional(),
});

export type WorkflowStepResult = z.output<typeof workflowStepResult>;

export const workflowStepAnswer = z.discriminatedUnion('state', [
  z.object({ state: z.literal('running') }),
  z.object({ state: z.literal('done'), result: workflowStepResult }),
]);

export type WorkflowStepAnswer = z.output<typeof workflowStepAnswer>;

/** The `code` of a key the runner does not know: it restarted, or never had it. */
export const WORKFLOW_STEP_UNKNOWN = 'workflow-step-unknown';
