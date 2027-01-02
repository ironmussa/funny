/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * The automatic model (openspec `auto-model-routing`): chooses the Claude model
 * of one turn. It always answers one. When the engine cannot, that is the
 * thread's previous model, or the default one.
 */
import type { AgentModel } from '@funny/shared';
import { DEFAULT_MODEL } from '@funny/shared/models';

import { log } from '../../lib/logger.js';
import { metric, recordHistogram } from '../../lib/telemetry.js';
import type { RouterEngine } from './engine.js';
import { toRoutingMessages, type RecentCall } from './history.js';
import { chooseTier, isContinuation, modelOfTier, type Tier } from './policy.js';

export interface ModelRouterDeps {
  /** Null on a server without the router's files. */
  engine(): RouterEngine | null;
  previousTier(threadId: string): Promise<Tier | undefined>;
  recentToolCalls(threadId: string): Promise<RecentCall[]>;
}

/** Why a model was chosen: what the engine said, or why it was not asked or did not say. */
type Reason = 'judged' | 'continuation' | 'not-installed' | 'engine-failed';

interface Choice {
  model: AgentModel;
  reason: Reason;
  difficulty?: number;
}

async function choose(deps: ModelRouterDeps, threadId: string, prompt: string): Promise<Choice> {
  const previous = await deps.previousTier(threadId);
  if (isContinuation(prompt)) {
    return { model: modelOfTier(previous ?? 'mid'), reason: 'continuation' };
  }
  const withoutEngine = previous ? modelOfTier(previous) : DEFAULT_MODEL;
  const engine = deps.engine();
  if (!engine) return { model: withoutEngine, reason: 'not-installed' };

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
    return { model: withoutEngine, reason: 'engine-failed' };
  }
  const { difficulty } = answer.value;
  return {
    model: modelOfTier(chooseTier(prompt, previous, answer.value)),
    reason: 'judged',
    difficulty,
  };
}

/** The model this turn of the thread runs on. */
export async function chooseModel(
  deps: ModelRouterDeps,
  threadId: string,
  prompt: string,
): Promise<AgentModel> {
  const startedAt = performance.now();
  const { model, reason, difficulty } = await choose(deps, threadId, prompt);
  const durationMs = performance.now() - startedAt;
  // What the thresholds are tuned with. Never the prompt.
  log.info('Automatic model chosen', {
    namespace: 'model-router',
    threadId,
    model,
    reason,
    difficulty,
    durationMs,
  });
  metric('model_router.choices', 1, { unit: '1', type: 'sum', attributes: { model, reason } });
  recordHistogram('model_router.duration', durationMs, { unit: 'ms', attributes: { reason } });
  return model;
}
