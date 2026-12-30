/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 * @domain depends: ThreadService, AgentRunner, ThreadManager, WSBroker
 *
 * Runner-only thread routes — agent operations and process management.
 * Thread data CRUD (list, get, update, delete, comments) is handled
 * by the server package directly.
 */

import { ClaudeCodeStartError } from '@funny/core/agents/claude-executable';
import { threadBodies } from '@funny/shared/contracts/threads';
import type { DomainError } from '@funny/shared/errors';
import { badRequest, conflict, forbidden, internal, notFound } from '@funny/shared/errors';
import { isJsonObject, type JsonValue } from '@funny/shared/json';
import { worktreeMissingMessage } from '@funny/shared/worktree-state';
import { Hono, type Context } from 'hono';
import { err } from 'neverthrow';
import type { z } from 'zod';

import { DataRequestTimeoutError } from '../lib/data-request-timeout-error.js';
import { log } from '../lib/logger.js';
import { metric } from '../lib/telemetry.js';
import { requestSpan } from '../middleware/tracing.js';
import { adoptRoleInputs } from '../services/agent-startup/role-inputs.js';
import { getServices } from '../services/service-registry.js';
import { isWorktreeCheckoutMissing } from '../services/thread-context.js';
import * as tm from '../services/thread-manager.js';
import { createIdleThread, createAndStartThread } from '../services/thread-service/create.js';
import { checkExpectedBranch } from '../services/thread-service/expected-branch.js';
import { forkThread } from '../services/thread-service/fork.js';
import { ThreadServiceError } from '../services/thread-service/helpers.js';
import {
  sendMessage,
  stopThread,
  approveToolCall,
  respondPermissionRequest,
  cancelQueuedMessage,
  runQueue,
  updateQueuedMessage as updateQueuedMessageService,
} from '../services/thread-service/messaging.js';
import { preparationStatus } from '../services/thread-service/preparation-status.js';
import { forkAndRewind, rewindCode } from '../services/thread-service/rewind.js';
import { extractShellEscapeCommand } from '../services/thread-service/shell-escape.js';
import { convertToWorktree } from '../services/thread-service/update.js';
import { uploadFile } from '../services/thread-service/upload.js';
import { worktreeRecovery } from '../services/thread-service/worktree-recovery.js';
import type { HonoEnv } from '../types/hono-env.js';
import { resultToResponse } from '../utils/result-response.js';
import { requireThread, steerFromContext } from '../utils/route-helpers.js';
import { readBody } from '../validation/request.js';
import {
  createThreadSchema,
  createIdleThreadSchema,
  forkThreadSchema,
  forkAndRewindSchema,
  rewindCodeSchema,
  sendMessageSchema,
  updateQueuedMessageSchema,
  updateToolCallOutputSchema,
  approveToolSchema,
  respondPermissionRequestSchema,
  uploadFileSchema,
  convertToWorktreeSchema,
  validate,
  withTrustedToolLists,
} from '../validation/schemas.js';
import { threadRecapRoutes } from './thread-recap.js';
import { threadWorkspaceRoutes } from './thread-workspace.js';

export const threadRoutes = new Hono<HonoEnv>();

// DELETE /api/threads/:id/scratch — removes a deleted scratch thread's directory.
threadRoutes.route('/', threadWorkspaceRoutes);

// POST /api/threads/:id/recap — owner-only recap on the utility model (thread-recap).
threadRoutes.route('/', threadRecapRoutes);

type SendMessageBody = z.infer<typeof sendMessageSchema>;

/**
 * Steer-share delegation (thread-sharing-steer): the only fields a non-owner
 * sharee may pass to `POST /:id/message`. Everything else in the schema
 * (provider, model, permissionMode, effort, allowedTools, disallowedTools,
 * baseBranch) mutates the OWNER's thread settings or widens what the agent may
 * do on the owner's machine, so it is dropped for delegated requests.
 */
function pickSteerMessageFields(body: SendMessageBody): SendMessageBody {
  return {
    content: body.content,
    images: body.images,
    fileReferences: body.fileReferences,
    symbolReferences: body.symbolReferences,
    forceQueue: body.forceQueue,
  };
}

/** Map a ThreadServiceError or unknown error to a DomainError */
function toDomainError(cause: unknown): DomainError {
  if (cause instanceof ThreadServiceError) {
    switch (cause.statusCode) {
      case 400:
        return badRequest(cause.message);
      case 403:
        return forbidden(cause.message);
      case 404:
        return notFound(cause.message);
      case 409:
        return conflict(cause.message);
      default:
        return internal(cause.message);
    }
  }

  // A Claude start refused for its executable: the message already says what to do.
  if (cause instanceof ClaudeCodeStartError) return internal(cause.message);

  // SAFETY: what thread-service rejects with besides ThreadServiceError is an
  // Error (or an error-like object from a provider SDK); only its optional
  // `message` string is read.
  const e = cause as { message?: string };
  return internal(e.message || 'Unknown error occurred');
}

/** Format a ThreadServiceError into an HTTP response via resultToResponse */
type RouteThread = NonNullable<Awaited<ReturnType<typeof tm.getThread>>>;

/** Runs `handler` for the route's `:id` thread when the caller may act on it, or answers why not. */
async function withThread(
  c: Context<HonoEnv>,
  handler: (route: {
    id: string;
    userId: string;
    thread: RouteThread;
  }) => Response | Promise<Response>,
): Promise<Response> {
  // SAFETY: only used on routes whose path declares :id.
  const id = c.req.param('id') as string;
  const userId = c.get('userId');
  const thread = await requireThread(id, userId);
  if (thread.isErr()) return resultToResponse(c, thread);
  return handler({ id, userId, thread: thread.value });
}

/** A failure the thread view already handles (its missing-worktree notice), not a fault of the runner. */
function isExpectedFailure(error: { message: string }): boolean {
  return error instanceof ThreadServiceError && error.kind === 'worktree-missing';
}

/** Answers a failed thread operation: logs it, ends its span as an error, maps it to HTTP. */
function failThreadOp(
  c: Context<HonoEnv>,
  span: { end: (status: 'ok' | 'error', message?: string) => void },
  message: string,
  threadId: string,
  error: { message: string },
) {
  const fields = { namespace: 'agent', threadId, error: error.message };
  if (isExpectedFailure(error)) log.warn(message, fields);
  else log.error(message, fields);
  span.end('error', error.message);
  return handleServiceError(c, error);
}

function handleServiceError(c: any, cause: unknown) {
  // The service wrapped a data operation's timeout: `handleError` answers those.
  if (cause instanceof ThreadServiceError && cause.cause instanceof DataRequestTimeoutError) {
    throw cause.cause;
  }
  return resultToResponse(c, err(toDomainError(cause)));
}

// ── Thread creation (agent operations) ───────────────────────

// POST /api/threads/idle
threadRoutes.post('/idle', async (c) => {
  const raw = await c.req.json<JsonValue>();
  const parsed = validate(createIdleThreadSchema, raw);
  if (parsed.isErr()) return resultToResponse(c, parsed);

  const userId = c.get('userId');

  const result = await createIdleThread({ ...parsed.value, userId });
  if (result.isErr()) return handleServiceError(c, result.error);
  return c.json(result.value, 201);
});

// POST /api/threads
threadRoutes.post('/', async (c) => {
  const raw = await c.req.json<JsonValue>();
  const parsed = validate(createThreadSchema, raw);
  if (parsed.isErr()) return resultToResponse(c, parsed);

  const userId = c.get('userId');
  const span = requestSpan(c, 'thread.create', {
    projectId: parsed.value.projectId,
    model: parsed.value.model,
  });

  const result = await createAndStartThread({ ...withTrustedToolLists(parsed.value), userId });
  if (result.isErr()) {
    span.end('error', result.error.message);
    return handleServiceError(c, result.error);
  }
  metric('threads.created', 1, { unit: '1', type: 'sum' });
  span.end('ok');
  return c.json(result.value, 201);
});

// POST /api/threads/:id/message
threadRoutes.post('/:id/message', async (c) => {
  const id = c.req.param('id');
  const raw = await c.req.json<JsonValue>();
  const parsed = validate(sendMessageSchema, raw);
  if (parsed.isErr()) return resultToResponse(c, parsed);

  const userId = c.get('userId');
  // Steer-share delegation (thread-sharing-steer): a verified `steer` grant on
  // this thread authorizes a non-owner sharee to send follow-ups. The cwd/agent
  // still resolve off the thread (owner's machine); the sharee only steers.
  const steer = steerFromContext(c);
  const threadResult = await requireThread(id, userId, steer);
  if (threadResult.isErr()) return resultToResponse(c, threadResult);

  // A non-owner only gets here through a verified steer grant. The sharee may
  // steer the conversation, never the owner's thread settings: drop every
  // field that would change provider/model/permission mode/tool allow-lists/
  // base branch (the client composer always sends them, so strip rather than
  // reject), and refuse `!cmd` shell escapes, which would run directly on the
  // owner's machine bypassing the agent's permission mode.
  const isSteerDelegation = threadResult.value.userId !== userId;
  if (isSteerDelegation && extractShellEscapeCommand(parsed.value.content) !== null) {
    log.warn('Refused shell escape from steer sharee', { namespace: 'agent', threadId: id });
    return resultToResponse(
      c,
      err(forbidden('Shell escape commands are not allowed on a shared thread')),
    );
  }
  // A worktree whose checkout is gone has no folder to start the agent in.
  if (isWorktreeCheckoutMissing(threadResult.value)) {
    log.warn('Refused a message: the worktree is gone', { namespace: 'agent', threadId: id });
    return c.json(
      { error: worktreeMissingMessage(threadResult.value.worktreePath), code: 'worktree-missing' },
      409,
    );
  }
  const { expectedBranch, ...message } = parsed.value;
  // The factory's follow-ups name the run's branch: a worktree switched to
  // another one refuses them before the agent runs (409).
  const onBranch = await checkExpectedBranch(threadResult.value.worktreePath, expectedBranch);
  if (onBranch.isErr()) {
    log.warn('Refused a follow-up: the worktree is not on the expected branch', {
      namespace: 'agent',
      threadId: id,
      expectedBranch,
    });
    return resultToResponse(c, onBranch);
  }
  const { roleInputs, ...rest } = message;
  await adoptRoleInputs(threadResult.value, id, roleInputs, !isSteerDelegation);
  const body = isSteerDelegation ? pickSteerMessageFields(rest) : rest;

  const span = requestSpan(c, 'thread.send_message', { threadId: id });
  const result = await sendMessage({ ...withTrustedToolLists(body), threadId: id, userId });
  if (result.isErr()) return failThreadOp(c, span, 'Failed to send message', id, result.error);
  span.end('ok');
  return c.json(result.value);
});

// POST /api/threads/:id/upload — write a user-attached file into the
// thread's working directory so the agent can read it on demand.
threadRoutes.post('/:id/upload', async (c) => {
  const id = c.req.param('id');
  const raw = await c.req.json<JsonValue>().catch(() => ({}));
  const parsed = validate(uploadFileSchema, raw);
  if (parsed.isErr()) return resultToResponse(c, parsed);

  const userId = c.get('userId');
  const orgId = c.get('organizationId') ?? undefined;
  const threadResult = await requireThread(id, userId);
  if (threadResult.isErr()) return resultToResponse(c, threadResult);

  const result = await uploadFile({
    threadId: id,
    userId,
    organizationId: orgId,
    provider: parsed.value.provider,
    filename: parsed.value.filename,
    contentBase64: parsed.value.contentBase64,
  });
  return resultToResponse(c, result);
});

// POST /api/threads/:id/stop
threadRoutes.post('/:id/stop', (c) =>
  withThread(c, async ({ id }) => {
    const result = await stopThread(id);
    if (result.isErr()) return handleServiceError(c, result.error);
    return c.json({ ok: true });
  }),
);

// POST /api/threads/:id/fork — fork the thread at a specific user message
threadRoutes.post('/:id/fork', (c) =>
  withThread(c, async ({ id, userId }) => {
    const parsed = await readBody(c, forkThreadSchema);
    if (parsed.isErr()) return resultToResponse(c, parsed);

    const span = requestSpan(c, 'thread.fork', { threadId: id });
    const result = await forkThread({
      sourceThreadId: id,
      messageId: parsed.value.messageId,
      title: parsed.value.title,
      userId,
    });
    if (result.isErr()) return failThreadOp(c, span, 'Failed to fork thread', id, result.error);
    metric('threads.forked', 1, { unit: '1', type: 'sum' });
    span.end('ok');
    return c.json(result.value, 201);
  }),
);

// POST /api/threads/:id/rewind — rewind code + truncate conversation in place
threadRoutes.post('/:id/rewind', (c) =>
  withThread(c, async ({ id, userId }) => {
    const parsed = await readBody(c, rewindCodeSchema);
    if (parsed.isErr()) return resultToResponse(c, parsed);

    const span = requestSpan(c, 'thread.rewind_code', { threadId: id });
    const result = await rewindCode({
      threadId: id,
      messageId: parsed.value.messageId,
      userId,
    });
    if (result.isErr()) return failThreadOp(c, span, 'Failed to rewind thread', id, result.error);
    span.end('ok');
    return c.json(result.value);
  }),
);

// POST /api/threads/:id/fork-and-rewind — fork the thread then rewind code on the fork
threadRoutes.post('/:id/fork-and-rewind', (c) =>
  withThread(c, async ({ id, userId }) => {
    const parsed = await readBody(c, forkAndRewindSchema);
    if (parsed.isErr()) return resultToResponse(c, parsed);

    const span = requestSpan(c, 'thread.fork_and_rewind', { threadId: id });
    const result = await forkAndRewind({
      sourceThreadId: id,
      messageId: parsed.value.messageId,
      title: parsed.value.title,
      userId,
    });
    if (result.isErr())
      return failThreadOp(c, span, 'Failed to fork-and-rewind thread', id, result.error);
    span.end('ok');
    return c.json(result.value, 201);
  }),
);

// POST /api/threads/:id/convert-to-worktree
threadRoutes.post('/:id/convert-to-worktree', (c) =>
  withThread(c, async ({ id, userId }) => {
    const parsed = await readBody(c, convertToWorktreeSchema);
    if (parsed.isErr()) return resultToResponse(c, parsed);

    const result = await convertToWorktree(id, userId, parsed.value.baseBranch);
    if (result.isErr()) return handleServiceError(c, result.error);
    return c.json({ ok: true });
  }),
);

// ── Missing worktree (missing-worktree-state) ───────────────
// The state is read from the repository when asked; nothing is restored or
// archived by reading it. The actions re-read it and refuse (409) one it no
// longer allows. The server lets only the thread's owner reach them.

// GET /api/threads/:id/worktree-state
threadRoutes.get('/:id/worktree-state', (c) =>
  withThread(c, async ({ id }) => {
    const result = await worktreeRecovery.inspect(id);
    if (result.isErr()) return handleServiceError(c, result.error);
    return c.json(result.value);
  }),
);

// POST /api/threads/:id/worktree/restore — Restore worktree / Recover commits
threadRoutes.post('/:id/worktree/restore', (c) =>
  withThread(c, async ({ id }) => {
    const span = requestSpan(c, 'thread.worktree_restore', { threadId: id });
    const result = await worktreeRecovery.restore(id);
    if (result.isErr())
      return failThreadOp(c, span, 'Failed to restore worktree', id, result.error);
    span.end('ok');
    return c.json(result.value);
  }),
);

// POST /api/threads/:id/worktree/continue — Continue in a new worktree
threadRoutes.post('/:id/worktree/continue', (c) =>
  withThread(c, async ({ id }) => {
    const span = requestSpan(c, 'thread.worktree_continue', { threadId: id });
    const result = await worktreeRecovery.continueInNewWorktree(id);
    if (result.isErr()) {
      return failThreadOp(c, span, 'Failed to continue in a new worktree', id, result.error);
    }
    span.end('ok');
    return c.json(result.value);
  }),
);

// POST /api/threads/:id/approve-tool
threadRoutes.post('/:id/approve-tool', async (c) => {
  const id = c.req.param('id');
  const userId = c.get('userId');
  const raw = await c.req.json<JsonValue>();
  const parsed = validate(approveToolSchema, raw);
  if (parsed.isErr()) return resultToResponse(c, parsed);

  const threadResult = await requireThread(id, userId);
  if (threadResult.isErr()) return resultToResponse(c, threadResult);

  try {
    // The lists a browser sends with an approval are not used: the restart runs
    // under the thread's policy plus the approved tool.
    const { allowedTools: _allowed, disallowedTools: _disallowed, ...approval } = parsed.value;
    await approveToolCall({ ...approval, threadId: id, userId });
    return c.json({ ok: true });
  } catch (error) {
    log.error('Failed to approve tool', { namespace: 'agent', threadId: id, error });
    return handleServiceError(c, error);
  }
});

// POST /api/threads/:id/permission-requests/:requestId/respond
// Structured ACP approval. This remains separate from the legacy heuristic
// route above so non-ACP providers keep their current restart semantics.
threadRoutes.post('/:id/permission-requests/:requestId/respond', async (c) => {
  const id = c.req.param('id');
  const requestId = c.req.param('requestId');
  const userId = c.get('userId');
  const raw = await c.req.json<JsonValue>().catch(() => ({}));
  const parsed = validate(
    respondPermissionRequestSchema,
    isJsonObject(raw) ? { ...raw, requestId } : { requestId },
  );
  if (parsed.isErr()) return resultToResponse(c, parsed);

  try {
    const result = await respondPermissionRequest({ ...parsed.value, threadId: id, userId });
    if (result.isErr()) return handleServiceError(c, result.error);
    return c.json({ ok: true });
  } catch (error) {
    log.error('Failed to respond to structured permission request', {
      namespace: 'agent',
      threadId: id,
      requestId,
      error,
    });
    return handleServiceError(c, error);
  }
});

// PATCH /api/threads/:id/tool-calls/:toolCallId — persist tool call output
threadRoutes.patch('/:id/tool-calls/:toolCallId', (c) =>
  withThread(c, async () => {
    const toolCallId = c.req.param('toolCallId');

    const raw = await c.req.json<JsonValue>();
    const parsed = validate(updateToolCallOutputSchema, raw);
    if (parsed.isErr()) return resultToResponse(c, parsed);

    try {
      await tm.updateToolCallOutput(toolCallId, parsed.value.output);
      return c.json({ ok: true });
    } catch (error) {
      return handleServiceError(c, error);
    }
  }),
);

// ── Thread events (runner-side storage) ──────────────────────

// GET /api/threads/:id/events
threadRoutes.get('/:id/events', (c) =>
  withThread(c, async ({ id }) => {
    const events = await getServices().threadEvents.getThreadEvents(id);
    return c.json({ events });
  }),
);

// GET /api/threads/:id/setup-status
// Where the thread's worktree preparation stands on this runner: creating,
// waiting in a queue (with its place), running its commands, done or failed;
// `unknown` when this runner has no record (it restarted, or never prepared
// it). The issue factory reads it for a preparing run (worktree-setup-queue, D6).
threadRoutes.get('/:id/setup-status', (c) =>
  withThread(c, async ({ id }) => c.json(preparationStatus.get(id) ?? { phase: 'unknown' })),
);

// ── Message Queue ────────────────────────────────────────────

// GET /api/threads/:id/queue
threadRoutes.get('/:id/queue', (c) =>
  withThread(c, async ({ id }) => {
    return c.json(await getServices().messageQueue.listQueue(id));
  }),
);

// POST /api/threads/:id/queue/run — the server resumed the queue, or marked
// `messageId` to be sent now, before it sent the request here.
threadRoutes.post('/:id/queue/run', (c) =>
  withThread(c, async ({ id }) => {
    const parsed = await readBody(c, threadBodies.runQueue);
    if (parsed.isErr()) return resultToResponse(c, parsed);
    const result = await runQueue(id, { sendNow: parsed.value.messageId !== undefined });
    if (result.isErr()) return handleServiceError(c, result.error);
    return c.json({ ok: true });
  }),
);

// DELETE /api/threads/:id/queue/:messageId
threadRoutes.delete('/:id/queue/:messageId', (c) =>
  withThread(c, async ({ id }) => {
    const messageId = c.req.param('messageId');

    const cancelResult = await cancelQueuedMessage(id, messageId);
    if (cancelResult.isErr()) return handleServiceError(c, cancelResult.error);
    return c.json({ ok: true, queuedCount: cancelResult.value.queuedCount });
  }),
);

// PATCH /api/threads/:id/queue/:messageId
threadRoutes.patch('/:id/queue/:messageId', async (c) => {
  const id = c.req.param('id');
  const messageId = c.req.param('messageId');
  const userId = c.get('userId');
  const raw = await c.req.json<JsonValue>().catch(() => ({}));
  const parsed = validate(updateQueuedMessageSchema, raw);
  if (parsed.isErr()) return resultToResponse(c, parsed);

  const threadResult = await requireThread(id, userId);
  if (threadResult.isErr()) return resultToResponse(c, threadResult);

  const updateResult = await updateQueuedMessageService(id, messageId, parsed.value.content);
  if (updateResult.isErr()) return handleServiceError(c, updateResult.error);
  return c.json({
    ok: true,
    queuedCount: updateResult.value.queuedCount,
    message: updateResult.value.queuedMessage,
  });
});
