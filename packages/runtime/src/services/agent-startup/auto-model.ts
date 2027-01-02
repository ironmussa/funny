import type { ApprovedCall } from '@funny/core/agents';
import type { AgentModel, AgentProvider } from '@funny/shared';
/**
 * The automatic model at agent start (openspec `auto-model-routing`): ask the
 * server which Claude model this turn runs on. It never stops a start: a
 * server that is slow, old or failing leaves the turn on the default model.
 */
import { errorMessage } from '@funny/shared/errors';
import { DEFAULT_MODEL, isAutoModel, isModelForProvider } from '@funny/shared/models';

import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import { isString } from '../../lib/value-guards.js';
import { stripInlineReferencedContent } from '../../utils/file-mentions.js';

/** Longer than the server takes to give up on its router and answer the default. */
const ANSWER_TIMEOUT_MS = 5_000;
/** The classifier reads a message's start and end; what is between never counts. */
const PROMPT_EDGE = 2_000;

export type FetchModelRoute = (
  threadId: string,
  prompt: string,
) => Promise<{ model?: string } | null>;

const defaultFetch: FetchModelRoute = async (threadId, prompt) => {
  const { remoteRouteModel } = await import('../remote-project-identity-client.js');
  return remoteRouteModel(threadId, prompt);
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

function routedModel(model: string | undefined): AgentModel {
  if (!isString(model)) throw new Error('The server answered no model');
  // SAFETY: isModelForProvider only looks the string up in the model registry.
  const candidate = model as AgentModel;
  if (!isModelForProvider('claude', candidate)) {
    throw new Error('The server answered an unknown model');
  }
  return candidate;
}

/** The Claude model a turn of a thread set to `auto` runs on. */
export async function resolveAutoModel(
  { threadId, prompt }: { threadId: string; prompt: string },
  fetchRoute: FetchModelRoute = defaultFetch,
  timeoutMs: number = ANSWER_TIMEOUT_MS,
): Promise<AgentModel> {
  try {
    const reply = await inTime(fetchRoute(threadId, routingText(prompt)), timeoutMs);
    return routedModel(reply?.model);
  } catch (error) {
    log.warn('Automatic model not available; using the default one', {
      namespace: 'auto-model',
      threadId,
      model: DEFAULT_MODEL,
      error: errorMessage(error),
    });
    metric('agent.auto_model.fallback', 1, { unit: '1', type: 'sum' });
    return DEFAULT_MODEL;
  }
}

/** What a start says about its model. */
interface ModelRequest {
  threadId: string;
  prompt: string;
  provider: AgentProvider;
  model: AgentModel;
  steer?: boolean;
  approvedCall?: ApprovedCall;
  lostSessionReplay?: boolean;
}

/** The model each thread set to `auto` runs its current turn on. */
export class AutoModels {
  private readonly current = new Map<string, AgentModel>();

  constructor(private readonly resolve: typeof resolveAutoModel = resolveAutoModel) {}

  /**
   * The model the process starts with. The automatic one is chosen per turn: a
   * start that goes on with a turn (a steer, an approved call, a replay after a
   * lost session) keeps that turn's model, which also keeps its live process.
   */
  async launchModel(request: ModelRequest): Promise<AgentModel> {
    const { threadId, prompt, provider, model } = request;
    if (!isAutoModel(provider, model)) return model;
    const sameTurn = request.steer || request.approvedCall || request.lostSessionReplay;
    const last = this.current.get(threadId);
    if (sameTurn && last) return last;
    const chosen = await this.resolve({ threadId, prompt });
    this.current.set(threadId, chosen);
    return chosen;
  }

  forget(threadId: string): void {
    this.current.delete(threadId);
  }
}
