/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * The automatic model (openspec `auto-model-routing`): chooses the provider and
 * model of one turn. It always answers. When the engine cannot, the turn runs
 * on the thread's previous level, or on the strongest one.
 */
import {
  canRunChoice,
  DEFAULT_AUTO_MODEL_LEVELS,
  type AutoModelLevel,
  type AutoModelLevels,
  type ModelChoice,
} from '@funny/shared/contracts/auto-model';
import { errorMessage } from '@funny/shared/errors';
import { DEFAULT_PROVIDER } from '@funny/shared/models';

import { log } from '../../lib/logger.js';
import { metric, recordHistogram } from '../../lib/telemetry.js';
import type { RouterEngine } from './engine.js';
import { toRoutingMessages, type RecentCall, type RoutedThread } from './history.js';
import { chooseLevel, isContinuation, modelOfLevel } from './policy.js';
import type { ChoiceReason, LoggedTurn, NewTurn } from './turn-log.js';

/**
 * Below the 5 s the runner waits (`agent-startup/auto-model.ts`): past this it
 * may have started another model, so a later choice must not be recorded.
 */
const DECISION_MS = 4_000;

/** What the runner asks at the start of a turn. */
export interface ThreadModelRequest {
  threadId: string;
  prompt: string;
  providers: readonly string[];
  unavailableModels: readonly string[];
  /** The start goes on with the last turn: a steer, an approved call, a replay. */
  sameTurn: boolean;
}

export interface Routed extends ModelChoice {
  /** The message the choice was put on, to show it there. */
  messageId: string | null;
}

export interface ModelRouterDeps {
  /** Null on a server without the router's files. */
  engine(): RouterEngine | null;
  thread(threadId: string): Promise<RoutedThread | undefined>;
  levels(userId: string): Promise<AutoModelLevels>;
  previousLevel(
    threadId: string,
    levels: AutoModelLevels,
    provider: string,
  ): Promise<AutoModelLevel | undefined>;
  lastTurn(threadId: string): Promise<LoggedTurn | undefined>;
  recentToolCalls(threadId: string): Promise<RecentCall[]>;
  recordModel(threadId: string, model: string): Promise<string | null>;
  startTurn(turn: NewTurn): Promise<void>;
}

interface Judged {
  level: AutoModelLevel;
  reason: ChoiceReason;
  difficulty?: number;
}

async function judge(
  deps: ModelRouterDeps,
  { threadId, prompt }: ThreadModelRequest,
  previous: AutoModelLevel | undefined,
): Promise<Judged> {
  if (isContinuation(prompt)) return { level: previous ?? 'mid', reason: 'continuation' };
  const withoutEngine = previous ?? 'frontier';
  const engine = deps.engine();
  if (!engine) return { level: withoutEngine, reason: 'not-installed' };

  const answer = await engine.route({
    prompt,
    messages: toRoutingMessages(await deps.recentToolCalls(threadId), prompt),
    pinned: previous === 'frontier',
  });
  if (answer.isErr()) {
    log.warn('Model router gave no answer', {
      namespace: 'model-router',
      threadId,
      failure: answer.error,
    });
    return { level: withoutEngine, reason: 'engine-failed' };
  }
  const { difficulty } = answer.value;
  return { level: chooseLevel(prompt, previous, answer.value), reason: 'judged', difficulty };
}

/** Record the turn. Its model is already on the message: a failure here must not change it. */
async function logTurn(deps: ModelRouterDeps, turn: NewTurn): Promise<void> {
  try {
    await deps.startTurn(turn);
  } catch (error) {
    log.error('Failed to record a routed turn', {
      namespace: 'model-router',
      threadId: turn.threadId,
      error: errorMessage(error),
    });
  }
}

/**
 * The provider and model this turn of the thread runs on. Rejects when the
 * runner can start none, or when the choice came too late for it.
 */
export async function routeTurn(
  deps: ModelRouterDeps,
  request: ThreadModelRequest,
  decisionMs = DECISION_MS,
): Promise<Routed> {
  const startedAt = performance.now();
  const { threadId } = request;
  if (request.sameTurn) {
    const last = await deps.lastTurn(threadId);
    if (last && canRunChoice(last, request)) {
      return { provider: last.provider, model: last.model, messageId: null };
    }
  }

  const thread = await deps.thread(threadId);
  const levels = thread ? await deps.levels(thread.userId) : DEFAULT_AUTO_MODEL_LEVELS;
  const current = thread?.provider ?? DEFAULT_PROVIDER;
  const previous = await deps.previousLevel(threadId, levels, current);
  const judged = await judge(deps, request, previous);
  const choice = modelOfLevel(judged.level, levels, {
    providers: request.providers,
    unavailableModels: request.unavailableModels,
    current,
  });
  if (!choice) throw new Error('The runner can start no model for this turn');
  if (performance.now() - startedAt > decisionMs) {
    throw new Error('The model was chosen too late for the runner');
  }
  const messageId = await deps.recordModel(threadId, choice.model);
  if (thread) {
    await logTurn(deps, {
      threadId,
      messageId,
      userId: thread.userId,
      costBefore: thread.cost,
      ...judged,
      ...choice,
    });
  }

  const durationMs = performance.now() - startedAt;
  // Never the prompt.
  log.info('Automatic model chosen', {
    namespace: 'model-router',
    threadId,
    ...choice,
    ...judged,
    durationMs,
  });
  const { reason, level } = judged;
  metric('model_router.choices', 1, {
    unit: '1',
    type: 'sum',
    attributes: { ...choice, level, reason },
  });
  recordHistogram('model_router.duration', durationMs, { unit: 'ms', attributes: { reason } });
  return { ...choice, messageId };
}
