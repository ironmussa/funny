/**
 * Create a thread that runs in its own sandbox (change thread-sandboxes).
 *
 * The server owns the whole flow so it works with the user's own runners
 * offline (e.g. from a phone): it writes the thread row itself (status
 * `setting_up`, mode `local` — the sandbox already isolates it), provisions the
 * sandbox in the background, and once the sandbox runner has the checkout it
 * marks the thread `pending` (as a ready worktree does) and sends the first
 * message there, which starts the agent. The server saves that first message
 * itself when it creates the thread, so it is in the conversation even when the
 * sandbox never comes up; the runner reuses it (`savedMessageId`) instead of
 * saving it again. A failure marks the thread `failed`.
 *
 * A thread whose sandbox failed before its agent ever started can be retried:
 * the user's next message provisions a new sandbox for the same thread and
 * starts the agent with the initial prompt plus that message. The two stay
 * separate messages in the conversation: the initial prompt is dated when the
 * thread was created, so it reads before the failure card and the new message
 * after it.
 *
 * A thread whose agent did run and whose sandbox was then lost is recovered the
 * same way, with the user's next message: the new sandbox puts back the copy of
 * the work the lost one left in GitHub, and the agent starts a new session with
 * the conversation so far (the old session's transcript was on the lost disk).
 */

import { factoryStageEnvironmentSchema } from '@funny/shared/contracts/factory-definition';
import { SANDBOX_AGENT_PROVIDERS } from '@funny/shared/models';
import { sandboxVariantOf, type SandboxVariant } from '@funny/shared/sandbox-variant';
import { isThreadId } from '@funny/shared/thread-id';
import { err, ok, type Result, type ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import type { CreationPayload, RunnerJson } from '../../modules/threads/index.js';
import { sandboxMachineRequestSchema } from './launch-request-schema.js';
import { SANDBOX_RANKS } from './sandbox-capacity.js';
import { sandboxErrorEventData, type SandboxErrorEventData } from './sandbox-events.js';
import type { SandboxStarter } from './sandbox-gate.js';
import type {
  PreparedSandboxLaunch,
  SandboxLaunchRefusal,
  SandboxLaunchRequest,
} from './sandbox-launch.js';
import type { SandboxQueueEntry, SandboxQueuePayload } from './sandbox-queue.js';
import type { ProvisionError } from './thread-sandbox-service.js';

const createSandboxThreadSchema = z
  .object({
    projectId: z.string().min(1),
    title: z.string().trim().max(200).optional(),
    prompt: z.string().min(1).max(500_000),
    // Only providers the LLM proxy holds a credential for can run in a sandbox.
    provider: z
      .string()
      .refine((p) => SANDBOX_AGENT_PROVIDERS.includes(p), {
        message: 'This provider is not available in sandboxes yet; use Claude.',
      })
      .optional(),
    model: z.string().min(1).max(128).optional(),
    permissionMode: z.string().min(1).max(64).optional(),
    effort: z.string().min(1).max(32).optional(),
    // The branch the sandbox checks out (it keeps the remote's default when absent).
    baseBranch: z.string().trim().min(1).max(255).optional(),
    // Without a connection, the caller's project sandbox is used (project-sandboxes).
    sandbox: sandboxMachineRequestSchema.partial({ connectionId: true }).optional(),
    // Who started it: the web composer, the issue factory or an automation's run.
    source: z.enum(['web', 'factory', 'automation']).optional(),
    // Prepare the sandbox and start no agent: it starts with the thread's first message.
    holdAgent: z.boolean().optional(),
    // The agent may only read, at every start (`threads.read_only`).
    readOnly: z.boolean().optional(),
    // What the factory stage it works for allows it (the browser route refuses the field).
    stageEnvironment: factoryStageEnvironmentSchema.optional(),
  })
  // The compose payload carries more fields; only the ones above are used here,
  // plus the message extras forwarded below.
  .passthrough();

/** A follow-up written on a failed sandbox thread; it retries the sandbox. */
export const retrySandboxThreadSchema = z
  .object({
    content: z.string().min(1).max(500_000),
    provider: createSandboxThreadSchema.shape.provider,
    model: z.string().min(1).max(128).optional(),
    permissionMode: z.string().min(1).max(64).optional(),
    effort: z.string().min(1).max(32).optional(),
  })
  .passthrough();

/** Message fields forwarded verbatim; the runner validates them. */
const FORWARDED_MESSAGE_FIELDS = [
  'images',
  'fileReferences',
  'symbolReferences',
  // A trusted creator's tool lists (the factory's step options): the browser
  // route refuses the field, and the runner ignores a browser's own lists.
  'toolOverride',
  // A read-only role's inputs (the issue's text): the runner writes them before the agent starts.
  'roleInputs',
] as const;

/**
 * The runner's `POST /api/threads/:id/message` body that starts a sandbox
 * thread's agent (its `sendMessageSchema`). The forwarded fields are not read
 * here: they go as the request carried them, and the runner validates them.
 * A retry forwards the rest of the user's message the same way.
 */
export type SandboxMessageBody = {
  content: string;
  provider?: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
  images?: unknown;
  fileReferences?: unknown;
  symbolReferences?: unknown;
  toolOverride?: unknown;
  roleInputs?: unknown;
  /** The first message the server already saved, so the runner does not save it again. */
  savedMessageId?: string;
  /** A retry: the never-answered initial prompt the agent sees first. */
  precedingPrompt?: string;
  precedingImages?: unknown[];
};

export interface SandboxThreadFailure {
  status: 400 | 403 | 404 | 409;
  code: string;
  message: string;
}

export interface NewSandboxThreadRow {
  id: string;
  projectId: string;
  userId: string;
  title: string;
  mode: 'local';
  runtime: 'sandbox';
  status: 'setting_up';
  stage: 'in_progress';
  provider?: string;
  model?: string;
  permissionMode?: string;
  baseBranch?: string;
  initialPrompt: string;
  source: 'web' | 'factory' | 'automation' | 'agent-spawn';
  /** The thread whose agent started this one (`source: 'agent-spawn'`). */
  parentThreadId?: string;
  /** `threads.read_only`: 1 when the agent may only read. */
  readOnly: 0 | 1;
  /** `threads.stage_environment` (JSON); null: no limits. */
  stageEnvironment: string | null;
  createdAt: string;
  updatedAt: string;
}

/** What a retry needs to know about the thread. */
export interface RetryableSandboxThread {
  projectId: string;
  runtime?: string | null;
  status: string;
  sessionId?: string | null;
  initialPrompt?: string | null;
  baseBranch?: string | null;
  createdAt?: string;
  /** Set while the next start must rebuild the conversation: the agent has run. */
  contextRecoveryReason?: string | null;
}

export interface SandboxThreadDeps {
  /**
   * The project's path when the caller may start threads on it; `{ refused: 403 }`
   * when they can see it but their role cannot steer; null when they cannot see it.
   */
  findAccessibleProject(
    userId: string,
    projectId: string,
  ): Promise<{ path: string } | { refused: 403 } | null>;
  /** The caller's sandbox for the project (project-sandboxes), or null when none. */
  projectSandbox(
    userId: string,
    projectId: string,
  ): Promise<{ connectionId: string; sizeId: string; variant: SandboxVariant } | null>;
  prepare(req: SandboxLaunchRequest): Promise<Result<PreparedSandboxLaunch, SandboxLaunchRefusal>>;
  insertThread(row: NewSandboxThreadRow): Promise<void>;
  /** The thread as stored, sent back to the caller as the created thread (undefined when absent). */
  loadThread(threadId: string): Promise<RunnerJson | undefined>;
  /** The caller's own thread, or null (another user's thread is not found). */
  findOwnedThread(userId: string, threadId: string): Promise<RetryableSandboxThread | null>;
  /** The machine the thread's last sandbox used, so a retry provisions the same. */
  previousSandbox(threadId: string): Promise<{
    connectionId: string;
    sizeId: string | null;
    variant: string;
    repoUrl: string | null;
    state: string;
  } | null>;
  /**
   * Save the thread's first user message, dated `timestamp`, unless the thread
   * already has a message. The saved message's id, or null when nothing was
   * saved. Never throws.
   */
  saveFirstMessage(input: FirstMessage): Promise<string | null>;
  /** Save a user message the sandbox runner will not save itself; its id, or null. Never throws. */
  saveMessage(input: FirstMessage): Promise<string | null>;
  /** The images of the thread's first user message, or null when it has none. */
  firstMessageImages(threadId: string): Promise<unknown[] | null>;
  /** A retry started: `failed` → `setting_up`. */
  markSettingUp(threadId: string): Promise<void>;
  /**
   * The sandbox is ready: `setting_up` → `pending`, so the agent can start.
   * `newSession`: it cannot resume its session, which was on the lost machine.
   */
  markReady(threadId: string, options: { newSession: boolean }): Promise<void>;
  /** The sandbox of a held thread is ready: `setting_up` → `idle`, until its first message. */
  markHeld(threadId: string): Promise<void>;
  /** Mark the thread failed and post the failure as a card in it. */
  markFailed(threadId: string, failure: SandboxErrorEventData): Promise<void>;
  sendMessage(input: {
    userId: string;
    threadId: string;
    body: SandboxMessageBody;
  }): ResultAsync<void, string>;
  /** Leave messages with a sleeping sandbox until it wakes (`sandbox-gate.ts`). */
  leaveMessage(
    threadId: string,
    ownerId: string,
    payload: Pick<SandboxQueuePayload, 'message' | 'others'>,
  ): Promise<Result<void, ProvisionError>>;
  newId(): string;
  now?: () => string;
}

type SandboxThreadInput = z.infer<typeof createSandboxThreadSchema>;

/** A follow-up on a failed sandbox thread, as the route parsed it (re-checked here). */
export type SandboxRetryPayload = z.input<typeof retrySandboxThreadSchema>;

/** A sandbox thread in line for its machine: the stored row, and when it joined the line. */
export interface StartedSandboxThread {
  thread: RunnerJson | undefined;
  started: Promise<void>;
}

export interface FirstMessage {
  userId: string;
  threadId: string;
  content: string;
  timestamp: string;
  images?: unknown[];
  model?: string;
  permissionMode?: string;
  effort?: string;
}

function parseSandboxThread(
  payload: CreationPayload,
): Result<SandboxThreadInput, SandboxThreadFailure> {
  const parsed = createSandboxThreadSchema.safeParse(payload);
  if (parsed.success) return ok(parsed.data);
  return err({
    status: 400,
    code: 'invalid',
    message: parsed.error.issues[0]?.message ?? 'Invalid sandbox thread',
  });
}

/**
 * The thread whose agent asked for a sandbox thread (`funny_spawn_thread`).
 * An argument of its own, never read from the payload: a browser writes that.
 */
export interface SandboxThreadParent {
  parentThreadId: string;
}

function newSandboxThreadRow(
  threadId: string,
  userId: string,
  input: SandboxThreadInput,
  createdAt: string,
  parent?: SandboxThreadParent,
): NewSandboxThreadRow {
  return {
    id: threadId,
    projectId: input.projectId,
    userId,
    title: input.title || input.prompt.slice(0, 80),
    mode: 'local',
    runtime: 'sandbox',
    status: 'setting_up',
    stage: 'in_progress',
    provider: input.provider,
    model: input.model,
    permissionMode: input.permissionMode,
    baseBranch: input.baseBranch,
    initialPrompt: input.prompt,
    source: parent ? 'agent-spawn' : (input.source ?? 'web'),
    parentThreadId: parent?.parentThreadId,
    readOnly: input.readOnly ? 1 : 0,
    stageEnvironment: input.stageEnvironment ? JSON.stringify(input.stageEnvironment) : null,
    createdAt,
    updatedAt: createdAt,
  };
}

/** The first message: the prompt, the agent settings and the forwarded extras. */
function firstMessageBody(input: SandboxThreadInput): SandboxMessageBody {
  const body: SandboxMessageBody = { content: input.prompt };
  for (const key of ['provider', 'model', 'permissionMode', 'effort'] as const) {
    if (input[key]) body[key] = input[key];
  }
  // The schema passes the payload's other fields through as they are.
  for (const key of FORWARDED_MESSAGE_FIELDS) {
    if (input[key] !== undefined) body[key] = input[key];
  }
  return body;
}

/** The never-answered initial prompt, unless the user just re-sent it. */
function unansweredInitialPrompt(
  thread: RetryableSandboxThread,
  input: z.infer<typeof retrySandboxThreadSchema>,
): string | null {
  const initial = thread.initialPrompt?.trim();
  return initial && initial !== input.content.trim() ? initial : null;
}

/**
 * The retried first message: what the user wrote, with the never-answered
 * initial prompt and its images ahead of it for the agent only (it is its own
 * message, already saved with them).
 */
function retryMessageBody(
  input: z.infer<typeof retrySandboxThreadSchema>,
  initialPrompt: string | null,
  initialImages: unknown[] | null,
): SandboxMessageBody {
  if (!initialPrompt) return { ...input };
  return {
    ...input,
    precedingPrompt: initialPrompt,
    precedingImages: initialImages?.length ? initialImages : undefined,
  };
}

/**
 * Only a sandbox that failed before its agent started can be retried: once
 * there is a session, follow-ups go to the sandbox runner (woken on demand).
 */
function checkRetryable(
  thread: RetryableSandboxThread | null,
): Result<RetryableSandboxThread, SandboxThreadFailure> {
  if (!thread) return err({ status: 404, code: 'not-found', message: 'Thread not found' });
  if (thread.runtime !== 'sandbox' || thread.status !== 'failed' || agentHasRun(thread)) {
    return err({
      status: 409,
      code: 'sandbox-not-retryable',
      message: 'Only a sandbox thread whose setup failed can be retried.',
    });
  }
  return ok(thread);
}

/** Whether the thread has a conversation with an agent, and maybe work, to go on with. */
const agentHasRun = (thread: RetryableSandboxThread) =>
  !!thread.sessionId || !!thread.contextRecoveryReason;

/** Only a sandbox that is gone is replaced: a stopped one still has its disk. */
const GONE_STATES = new Set(['lost', 'failed']);

/** Threads with a retry being prepared, so a double submit starts one sandbox. */
const retriesInFlight = new Set<string>();

const refusal = (
  status: SandboxThreadFailure['status'],
  code: string,
  message: string,
): SandboxThreadFailure => ({ status, code, message });

const invalidMessage = (error: z.ZodError): SandboxThreadFailure =>
  refusal(400, 'invalid', error.issues[0]?.message ?? 'Invalid message');

/** The launchable project, or the 404 / 403 a sandbox thread start answers. */
function projectRefusal(
  found: { path: string } | { refused: 403 } | null,
): Result<{ path: string }, SandboxThreadFailure> {
  if (!found) return err({ status: 404, code: 'not-found', message: 'Project not found' });
  if ('refused' in found) {
    return err({
      status: 403,
      code: 'forbidden',
      message: 'Starting a thread needs contributor access to the project',
    });
  }
  return ok(found);
}

/** What to provision a thread's sandbox on. */
interface SandboxMachine {
  connectionId: string;
  sizeId?: string;
  variant?: SandboxVariant;
}

/** The machine a retry provisions: the thread's last one, else the project's sandbox. */
async function retryMachine(
  deps: SandboxThreadDeps,
  userId: string,
  threadId: string,
  projectId: string,
): Promise<Result<SandboxMachine & { repoUrl?: string }, SandboxThreadFailure>> {
  const previous = await deps.previousSandbox(threadId);
  if (previous) {
    return ok({
      connectionId: previous.connectionId,
      sizeId: previous.sizeId ?? undefined,
      variant: sandboxVariantOf(previous.variant),
      repoUrl: previous.repoUrl ?? undefined,
    });
  }
  const configured = await deps.projectSandbox(userId, projectId);
  if (configured) return ok(configured);
  return err({
    status: 409,
    code: 'project-sandbox-not-configured',
    message: 'This project has no sandbox configured. Choose one in the project settings.',
  });
}

/** The thread whose lost sandbox to replace, its project and the machine to provision. */
async function recoveryTarget(deps: SandboxThreadDeps, userId: string, threadId: string) {
  const thread = await deps.findOwnedThread(userId, threadId);
  if (!thread) return err(refusal(404, 'not-found', 'Thread not found'));
  const previous = await deps.previousSandbox(threadId);
  const lost = previous && GONE_STATES.has(previous.state) ? previous : null;
  if (thread.runtime !== 'sandbox' || thread.status === 'setting_up' || !lost) {
    return err(refusal(409, 'sandbox-not-lost', 'The sandbox of this thread is not lost.'));
  }
  if (!agentHasRun(thread)) {
    return err(
      refusal(409, 'sandbox-not-recoverable', 'This thread has not worked in a sandbox yet.'),
    );
  }
  const project = projectRefusal(await deps.findAccessibleProject(userId, thread.projectId));
  if (project.isErr()) return err(project.error);
  return ok({ thread, project, lost });
}

/** Tell the thread and its owner why its agent did not start. */
async function reportFailure(
  deps: Pick<SandboxThreadDeps, 'markFailed'>,
  threadId: string,
  failure: SandboxErrorEventData,
): Promise<void> {
  log.warn('Sandbox thread could not start', {
    namespace: 'thread-sandboxes',
    threadId,
    phase: failure.phase,
    kind: failure.kind,
    error: failure.message,
  });
  metric('thread_sandboxes.threads_failed', 1, {
    unit: '1',
    attributes: { phase: failure.phase, kind: failure.kind ?? 'unknown' },
  });
  await deps.markFailed(threadId, failure);
}

/**
 * A request for a sandbox that did not join the line. One that lost to another
 * request (a retry on another server) is no failure of the thread, which is
 * getting its machine: what it brought waits with that machine instead.
 */
async function requestNotQueued(
  deps: Pick<SandboxThreadDeps, 'leaveMessage'>,
  { threadId, userId }: { threadId: string; userId: string },
  { message, others }: Pick<SandboxQueuePayload, 'message' | 'others'>,
  error: ProvisionError,
): Promise<Result<void, ProvisionError>> {
  if (error.kind !== 'already-provisioned') return err(error);
  if (!message && !others) return ok(undefined);
  return deps.leaveMessage(threadId, userId, { message, others });
}

/** What waits with an entry, in the order the agent gets it. */
const messagesOf = ({ payload }: SandboxQueueEntry): SandboxMessageBody[] => [
  ...(payload.message ? [payload.message] : []),
  ...(payload.others ?? []),
];

/** What the gate does with a thread whose turn came (`sandbox-gate.ts`). */
function createSandboxStarter(deps: SandboxThreadDeps): SandboxStarter {
  /** Put a waiting message in line for a new machine: the one it wanted to wake is gone. */
  async function replaceLost(entry: SandboxQueueEntry): Promise<Result<void, string>> {
    const { threadId, userId, payload } = entry;
    const thread = await deps.findOwnedThread(userId, threadId);
    const previous = await deps.previousSandbox(threadId);
    if (!thread || !previous) return err('The sandbox of this thread no longer exists.');
    const project = projectRefusal(await deps.findAccessibleProject(userId, thread.projectId));
    if (project.isErr()) return err(project.error.message);
    const launch = await deps.prepare({
      userId,
      threadId,
      projectId: thread.projectId,
      projectPath: project.value.path,
      branch: thread.baseBranch ?? undefined,
      connectionId: previous.connectionId,
      sizeId: previous.sizeId ?? undefined,
      variant: sandboxVariantOf(previous.variant),
      repoUrl: previous.repoUrl ?? undefined,
      restoreBackup: true,
    });
    if (launch.isErr()) return err(launch.error.message);
    const { message, others } = payload;
    const queued = await launch.value.enqueue(
      { message, others, newSession: true },
      { fromPerson: entry.rank === SANDBOX_RANKS.person },
    );
    if (queued.isOk()) return ok(undefined);
    const settled = await requestNotQueued(deps, entry, payload, queued.error);
    return settled.mapErr((error) => error.message);
  }

  return {
    markWaiting: (threadId) => deps.markSettingUp(threadId),

    async deliver(entry) {
      const { threadId, userId } = entry;
      const bodies = messagesOf(entry);
      if (bodies.length === 0) {
        if (entry.payload.held) await deps.markHeld(threadId);
        return;
      }
      // Like a ready worktree: the agent may only start from `pending`, so the
      // thread leaves `setting_up` before its first message is sent.
      await deps.markReady(threadId, { newSession: entry.payload.newSession ?? false });
      for (const body of bodies) {
        const sent = await deps.sendMessage({ userId, threadId, body });
        if (sent.isErr()) {
          return reportFailure(
            deps,
            threadId,
            sandboxErrorEventData('start', `The agent could not be started: ${sent.error}`),
          );
        }
      }
      metric('thread_sandboxes.threads_started', 1, { unit: '1' });
    },

    async fail(entry, phase, error) {
      const { threadId, userId } = entry;
      if (messagesOf(entry).length === 0) {
        // Nobody waits for an answer in the thread (a factory step wanted its machine),
        // unless the thread itself still says it is being set up.
        const thread = await deps.findOwnedThread(userId, threadId);
        if (thread?.status !== 'setting_up') return;
      }
      await reportFailure(deps, threadId, sandboxErrorEventData(phase, error));
    },

    async replace(entry) {
      if (messagesOf(entry).length === 0) return;
      const replaced = await replaceLost(entry);
      if (replaced.isErr()) {
        await reportFailure(deps, entry.threadId, sandboxErrorEventData('setup', replaced.error));
      }
    },
  };
}

export function createSandboxThreadLauncher(deps: SandboxThreadDeps) {
  const now = deps.now ?? (() => new Date().toISOString());

  /**
   * The connection, size and variant to provision: the ones the request names, else the
   * caller's project sandbox. The launch re-checks that the connection is theirs.
   */
  async function resolveMachine(
    userId: string,
    input: SandboxThreadInput,
  ): Promise<Result<SandboxMachine, SandboxThreadFailure>> {
    const requested = input.sandbox?.connectionId;
    if (requested) return ok({ connectionId: requested, sizeId: input.sandbox?.sizeId });
    const configured = await deps.projectSandbox(userId, input.projectId);
    if (!configured) {
      return err({
        status: 409,
        code: 'project-sandbox-not-configured',
        message: 'This project has no sandbox configured. Choose one in the project settings.',
      });
    }
    return ok({
      connectionId: configured.connectionId,
      sizeId: input.sandbox?.sizeId ?? configured.sizeId,
      variant: configured.variant,
    });
  }

  /** Put the thread in line for its machine; its messages go to the agent once it is up. */
  async function joinLine(
    thread: { threadId: string; userId: string },
    launch: PreparedSandboxLaunch,
    messages: Omit<SandboxQueuePayload, 'launch'>,
    options?: { fromPerson: boolean },
  ): Promise<void> {
    const { threadId } = thread;
    try {
      const queued = await launch.enqueue(messages, options);
      if (queued.isOk()) return;
      const settled = await requestNotQueued(deps, thread, messages, queued.error);
      if (settled.isErr()) {
        await reportFailure(deps, threadId, sandboxErrorEventData('setup', settled.error));
      }
    } catch (error) {
      log.error('Sandbox thread launch crashed', {
        namespace: 'thread-sandboxes',
        threadId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The never-answered initial prompt, saved as the first message of a thread
   * created before the server saved first messages (it has none yet).
   */
  async function saveUnansweredInitialPrompt(
    userId: string,
    threadId: string,
    thread: RetryableSandboxThread,
    input: z.infer<typeof retrySandboxThreadSchema>,
  ): Promise<string | null> {
    const initialPrompt = unansweredInitialPrompt(thread, input);
    if (!initialPrompt) return null;
    await deps.saveFirstMessage({
      userId,
      threadId,
      content: initialPrompt,
      timestamp: thread.createdAt ?? now(),
    });
    return initialPrompt;
  }

  /** The failed thread to retry, its project and the machine to provision. */
  async function retryTarget(userId: string, threadId: string) {
    const retryable = checkRetryable(await deps.findOwnedThread(userId, threadId));
    if (retryable.isErr()) return err(retryable.error);
    const thread = retryable.value;
    const project = projectRefusal(await deps.findAccessibleProject(userId, thread.projectId));
    if (project.isErr()) return err(project.error);
    const machine = await retryMachine(deps, userId, threadId, thread.projectId);
    if (machine.isErr()) return err(machine.error);
    return ok({ thread, project, machine: machine.value });
  }

  /** Save what the owner wrote in the conversation; yields its id. */
  const saveOwnerMessage = (
    userId: string,
    threadId: string,
    message: z.infer<typeof retrySandboxThreadSchema>,
  ) => {
    const { content, images, model, permissionMode, effort } = message;
    return deps.saveMessage({
      userId,
      threadId,
      content,
      timestamp: now(),
      images: Array.isArray(images) ? images : undefined,
      model,
      permissionMode,
      effort,
    });
  };

  async function prepareRecovery(
    userId: string,
    threadId: string,
    payload: SandboxRetryPayload,
  ): Promise<Result<StartedSandboxThread, SandboxThreadFailure>> {
    const parsed = retrySandboxThreadSchema.safeParse(payload);
    if (!parsed.success) return err(invalidMessage(parsed.error));
    const target = await recoveryTarget(deps, userId, threadId);
    if (target.isErr()) return err(target.error);
    const { thread, project, lost } = target.value;

    const launch = await deps.prepare({
      userId,
      threadId,
      projectId: thread.projectId,
      projectPath: project.value.path,
      branch: thread.baseBranch ?? undefined,
      connectionId: lost.connectionId,
      sizeId: lost.sizeId ?? undefined,
      variant: sandboxVariantOf(lost.variant),
      repoUrl: lost.repoUrl ?? undefined,
      restoreBackup: true,
    });
    if (launch.isErr()) return err({ status: 409, ...launch.error });

    // Saved now, not by the runner: the message must not be lost with a setup that fails.
    const savedMessageId = await saveOwnerMessage(userId, threadId, parsed.data);
    await deps.markSettingUp(threadId);
    metric('thread_sandboxes.threads_recovered', 1, { unit: '1' });
    const body: SandboxMessageBody = savedMessageId
      ? { ...parsed.data, savedMessageId }
      : { ...parsed.data };
    const started = joinLine(
      { threadId, userId },
      launch.value,
      { message: body, newSession: true },
      { fromPerson: true },
    );
    return ok({ thread: await deps.loadThread(threadId), started });
  }

  /** Run one retry or recovery of a thread at a time, so a double submit starts one sandbox. */
  async function once(
    threadId: string,
    run: () => Promise<Result<StartedSandboxThread, SandboxThreadFailure>>,
  ): Promise<Result<StartedSandboxThread, SandboxThreadFailure>> {
    if (retriesInFlight.has(threadId)) {
      return err(
        refusal(409, 'sandbox-retry-in-progress', 'This sandbox is already being retried.'),
      );
    }
    retriesInFlight.add(threadId);
    try {
      return await run();
    } finally {
      retriesInFlight.delete(threadId);
    }
  }

  async function prepareRetry(
    userId: string,
    threadId: string,
    payload: SandboxRetryPayload,
  ): Promise<Result<StartedSandboxThread, SandboxThreadFailure>> {
    const parsed = retrySandboxThreadSchema.safeParse(payload);
    if (!parsed.success) return err(invalidMessage(parsed.error));
    const target = await retryTarget(userId, threadId);
    if (target.isErr()) return err(target.error);
    const { thread, project, machine } = target.value;

    const launch = await deps.prepare({
      userId,
      threadId,
      projectId: thread.projectId,
      projectPath: project.value.path,
      branch: thread.baseBranch ?? undefined,
      ...machine,
    });
    if (launch.isErr()) return err({ status: 409, ...launch.error });

    const initialPrompt = await saveUnansweredInitialPrompt(userId, threadId, thread, parsed.data);
    const initialImages = initialPrompt ? await deps.firstMessageImages(threadId) : null;
    await deps.markSettingUp(threadId);
    metric('thread_sandboxes.threads_retried', 1, { unit: '1' });
    const message = retryMessageBody(parsed.data, initialPrompt, initialImages);
    const started = joinLine({ threadId, userId }, launch.value, { message }, { fromPerson: true });
    return ok({ thread: await deps.loadThread(threadId), started });
  }

  /** The owner's message to a sandbox that has to wait: saved now, handed over when it wakes. */
  async function leaveMessage(
    userId: string,
    threadId: string,
    payload: SandboxRetryPayload,
  ): Promise<Result<void, SandboxThreadFailure>> {
    const parsed = retrySandboxThreadSchema.safeParse(payload);
    if (!parsed.success) return err(invalidMessage(parsed.error));
    const savedMessageId = await saveOwnerMessage(userId, threadId, parsed.data);
    // Not saved: the runner saves it then, so it is not joined to another one.
    const left = await deps.leaveMessage(
      threadId,
      userId,
      savedMessageId
        ? { message: { ...parsed.data, savedMessageId } }
        : { others: [{ ...parsed.data }] },
    );
    return left.mapErr((error) => refusal(409, error.kind, error.message));
  }

  return {
    starter: createSandboxStarter(deps),
    leaveMessage,

    /**
     * Provision a new sandbox for a thread whose setup failed and start its
     * agent with the initial prompt plus the message the user just wrote.
     * `started` settles like {@link create}'s.
     */
    async retry(
      userId: string,
      threadId: string,
      payload: SandboxRetryPayload,
    ): Promise<Result<StartedSandboxThread, SandboxThreadFailure>> {
      return once(threadId, () => prepareRetry(userId, threadId, payload));
    },

    /**
     * Replace a thread's lost sandbox with a new one, put its copied work back
     * and give its agent the message the user just wrote, after the
     * conversation so far. `started` settles like {@link create}'s.
     */
    async recover(
      userId: string,
      threadId: string,
      payload: SandboxRetryPayload,
    ): Promise<Result<StartedSandboxThread, SandboxThreadFailure>> {
      return once(threadId, () => prepareRecovery(userId, threadId, payload));
    },

    /**
     * Validate, create the thread and put its sandbox in line. `started` settles
     * when it is in line (or the thread was marked failed); the gate starts it.
     */
    async create(
      userId: string,
      payload: CreationPayload,
      parent?: SandboxThreadParent,
    ): Promise<Result<StartedSandboxThread, SandboxThreadFailure>> {
      const parsed = parseSandboxThread(payload);
      if (parsed.isErr()) return err(parsed.error);
      const input = parsed.value;
      const project = projectRefusal(await deps.findAccessibleProject(userId, input.projectId));
      if (project.isErr()) return err(project.error);

      const machine = await resolveMachine(userId, input);
      if (machine.isErr()) return err(machine.error);

      // A client-chosen id was checked by the route (openspec `optimistic-thread-create`).
      const threadId = isThreadId(payload.id) ? payload.id : deps.newId();
      const launch = await deps.prepare({
        userId,
        threadId,
        projectId: input.projectId,
        projectPath: project.value.path,
        branch: input.baseBranch,
        ...machine.value,
        repoUrl: input.sandbox?.repoUrl,
      });
      if (launch.isErr()) return err({ status: 409, ...launch.error });

      const createdAt = now();
      await deps.insertThread(newSandboxThreadRow(threadId, userId, input, createdAt, parent));
      if (input.holdAgent) {
        const held = joinLine({ threadId, userId }, launch.value, { held: true });
        await held;
        return ok({ thread: await deps.loadThread(threadId), started: held });
      }
      const body = firstMessageBody(input);
      const savedMessageId = await deps.saveFirstMessage({
        userId,
        threadId,
        content: input.prompt,
        timestamp: createdAt,
        images: Array.isArray(body.images) ? body.images : undefined,
        model: input.model,
        permissionMode: input.permissionMode,
        effort: input.effort,
      });
      if (savedMessageId) body.savedMessageId = savedMessageId;

      const started = joinLine({ threadId, userId }, launch.value, { message: body });
      // In line before the caller hears of the thread, so a restart does not lose it.
      await started;
      return ok({ thread: await deps.loadThread(threadId), started });
    },
  };
}
