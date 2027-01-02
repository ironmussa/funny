/**
 * The automatic model at agent start (openspec `auto-model-routing`): ask the
 * server which provider and model this turn runs on, with what a small model of
 * the owner's said of the message (`auto-model-judge.ts`). A server that is slow, old
 * or failing does not stop a start: the turn runs on a default model. Only a
 * runner without any provider that holds the thread's limits refuses it.
 */
import type { ApprovedCall } from '@funny/core/agents';
import type { AgentModel, AgentProvider, PermissionMode } from '@funny/shared';
import {
  canRunChoice,
  fallbackChoice,
  type ModelChoice,
  type Runnable,
} from '@funny/shared/contracts/auto-model';
import { isContinuation } from '@funny/shared/contracts/auto-model-judge';
import { normalizeEffort } from '@funny/shared/effort-levels';
import { errorMessage } from '@funny/shared/errors';
import { DEFAULT_PROVIDER, isAutoModel, providerModelProblem } from '@funny/shared/models';
import type { DataOperationInput } from '@funny/shared/runner-data-operations';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { stripInlineReferencedContent } from '../../utils/file-mentions.js';
import type { IThreadManager, RuntimeThreadRecord } from '../server-interfaces.js';
import { judgeMessage } from './auto-model-judge.js';
import { runnableProviders } from './runnable-providers.js';

/** Longer than the server takes to give up on its router and answer without it. */
const ANSWER_TIMEOUT_MS = 5_000;
/** The classifier reads a message's start and end; what is between never counts. */
const PROMPT_EDGE = 2_000;

export type ModelRouteRequest = Omit<DataOperationInput<'data:route_model'>, 'type'>;

interface RouteReply {
  provider?: string;
  model?: string;
  level?: string;
}

export type FetchModelRoute = (request: ModelRouteRequest) => Promise<RouteReply | null>;

const defaultFetch: FetchModelRoute = async (request) => {
  const { remoteRouteModel } = await import('../remote-project-identity-client.js');
  return remoteRouteModel(request);
};

function routingText(prompt: string): string {
  const text = stripInlineReferencedContent(prompt);
  if (text.length <= PROMPT_EDGE * 2) return text;
  return `${text.slice(0, PROMPT_EDGE)}\n${text.slice(-PROMPT_EDGE)}`;
}

/** The answer, or a rejection once `timeoutMs` passed. */
async function inTime<T>(answer: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The server did not answer in time')), timeoutMs);
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What a turn runs on. */
export interface TurnModel {
  provider: AgentProvider;
  model: AgentModel;
  /** The thread is on the strongest level and stays there: nothing to judge. */
  onTop?: boolean;
}

/** The server's answer, checked against what this runner said it can run. */
function routedModel(reply: RouteReply | null, runnable: Runnable): TurnModel {
  const { provider, model, level } = reply ?? {};
  if (!provider || !model) throw new Error('The server answered no model');
  if (!canRunChoice({ provider, model }, runnable)) {
    throw new Error('The server answered a model that cannot run this turn');
  }
  if (providerModelProblem(provider, model)) {
    throw new Error('The server answered an unknown model');
  }
  return { ...turnModel({ provider, model }), ...(level === 'frontier' && { onTop: true }) };
}

/** A checked choice as the start takes it. */
function turnModel({ provider, model }: ModelChoice): TurnModel {
  // SAFETY: a provider this runner detected, and a model checked against it.
  return { provider: provider as AgentProvider, model: model as AgentModel };
}

/** A provider's own command (`/compact`): another provider has no such command. */
const NATIVE_COMMAND = /^\s*\/[\w:-]+(\s|$)/;

/**
 * What can run this turn; a native command stays on the thread's provider. When
 * that one cannot hold the limits, the command of a live session is refused:
 * another provider would drop the session the command is about.
 */
function turnRunnable(prompt: string, runnable: Runnable, hasSession: boolean): Runnable {
  const { current, providers } = runnable;
  if (!NATIVE_COMMAND.test(prompt)) return runnable;
  if (providers.includes(current)) return { ...runnable, providers: [current] };
  if (!hasSession) return runnable;
  throw new Error(
    `This command belongs to ${current}, which cannot run this thread with its permission mode and limits. Change the permission mode, or send a message that is not a command.`,
  );
}

/** What a start says about the model it wants. */
export interface AutoModelRequest {
  threadId: string;
  prompt: string;
  permissionMode: PermissionMode;
  allowedTools?: string[];
  disallowedTools?: string[];
  steer?: boolean;
  approvedCall?: ApprovedCall;
  lostSessionReplay?: boolean;
}

/** The provider and model a turn of a thread set to the automatic model runs on. */
export async function resolveAutoModel(
  request: AutoModelRequest,
  thread: RuntimeThreadRecord | undefined,
  {
    fetchRoute = defaultFetch,
    runnable = runnableProviders,
    judge = judgeMessage,
    timeoutMs = ANSWER_TIMEOUT_MS,
    keep,
    onTop = false,
  }: {
    fetchRoute?: FetchModelRoute;
    runnable?: typeof runnableProviders;
    judge?: typeof judgeMessage;
    timeoutMs?: number;
    /** What the turn this start goes on with runs on. */
    keep?: TurnModel;
    /** The thread's last turn was already on the strongest level. */
    onTop?: boolean;
  } = {},
): Promise<TurnModel> {
  const { threadId, prompt, permissionMode, allowedTools, disallowedTools } = request;
  const current = thread?.provider || DEFAULT_PROVIDER;
  const installed = await runnable({
    thread,
    permissionMode,
    override: { allowedTools, disallowedTools },
  });
  const able = turnRunnable(prompt, { ...installed, current }, !!thread?.sessionId);
  // Checked again for a turn that goes on: its permission mode can have changed.
  if (keep && canRunChoice(keep, able)) return keep;
  const fallback = fallbackChoice(able);
  if (!fallback) {
    throw new Error(
      'Auto found no installed provider that can run this thread with its permission mode and limits. Choose a model, or change the permission mode.',
    );
  }
  try {
    const sameTurn = !!(request.steer || request.approvedCall || request.lostSessionReplay);
    const { providers, unavailableModels } = able;
    const text = routingText(prompt);
    const needsJudge = !sameTurn && !onTop && !isContinuation(text);
    const route = {
      threadId,
      prompt: text,
      providers: [...providers],
      unavailableModels: [...unavailableModels],
      sameTurn,
      verdict: needsJudge ? await judge(text, thread) : undefined,
    };
    return routedModel(await inTime(fetchRoute(route), timeoutMs), able);
  } catch (error) {
    log.warn('Automatic model not available; using the default one', {
      namespace: 'auto-model',
      threadId,
      ...fallback,
      error: errorMessage(error),
    });
    metric('agent.auto_model.fallback', 1, { unit: '1', type: 'sum' });
    return turnModel(fallback);
  }
}

/**
 * The automatic model chose another provider than the thread's last turn ran
 * on: the thread moves to it, and its history is rebuilt into the prompt, as
 * when the user changes the provider by hand. A start with a fixed model moves
 * nothing.
 */
export async function followAuto(
  threads: Pick<IThreadManager, 'updateThread'>,
  thread: RuntimeThreadRecord | undefined,
  requestedModel: string,
  provider: AgentProvider,
): Promise<RuntimeThreadRecord | undefined> {
  if (!isAutoModel(requestedModel) || !thread || thread.provider === provider) return thread;
  const session = thread.sessionId
    ? { sessionId: null, contextRecoveryReason: 'provider_changed' }
    : {};
  await threads.updateThread(thread.id, { provider, ...session });
  return { ...thread, provider, ...session };
}

/** What each thread runs its current turn on, for the starts that go on with it. */
export class AutoModels {
  private readonly current = new Map<string, TurnModel>();

  constructor(private readonly resolve: typeof resolveAutoModel = resolveAutoModel) {}

  /**
   * The start with a real provider and model. The automatic one is chosen per
   * turn: a start that goes on with a turn (a steer, an approved call, a replay
   * after a lost session) keeps that turn's, which also keeps its live process.
   */
  async applyTo<Request extends AutoModelRequest & TurnModel & { effort?: string }>(
    request: Request,
    thread: RuntimeThreadRecord | undefined,
  ): Promise<Request> {
    const { threadId, provider, model, effort } = request;
    if (!isAutoModel(model)) {
      // A steer can go back to the automatic model, which then keeps this one.
      this.current.set(threadId, { provider, model });
      return request;
    }
    const sameTurn = request.steer || request.approvedCall || request.lostSessionReplay;
    const last = this.current.get(threadId);
    const chosen = await this.resolve(request, thread, {
      keep: sameTurn ? last : undefined,
      onTop: last?.onTop,
    });
    this.current.set(threadId, chosen);
    const { provider: nextProvider, model: nextModel } = chosen;
    return {
      ...request,
      provider: nextProvider,
      model: nextModel,
      effort: effort && (normalizeEffort(nextModel, nextProvider, effort) || undefined),
    };
  }

  forget(threadId: string): void {
    this.current.delete(threadId);
  }
}
