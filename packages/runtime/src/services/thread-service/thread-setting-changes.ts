/**
 * The settings a follow-up may change on its thread (permission mode, model,
 * provider, base branch): persisted, and the browser told of a provider or
 * model switch.
 */
import type { AgentModel, AgentProvider } from '@funny/shared';
import { DEFAULT_MODEL, DEFAULT_PROVIDER, isAutoModel } from '@funny/shared/models';

import type { RuntimeThreadUpdate } from '../server-interfaces.js';
import * as tm from '../thread-manager.js';
import { emitAgentSelection } from './helpers.js';

interface SettingParams {
  threadId: string;
  userId: string;
  permissionMode?: string;
  model?: string;
  provider?: string;
  baseBranch?: string;
}

interface SettingThread {
  userId?: string | null;
  permissionMode?: string | null;
  model?: string | null;
  provider?: string | null;
  baseBranch?: string | null;
  sessionId?: string | null;
}

/** The provider and model a message asks for. */
export function agentOfMessage(
  params: { provider?: AgentProvider; model?: string },
  thread: { provider?: AgentProvider | null; model?: string | null },
) {
  // SAFETY: params.model passed agentModelSchema at the route and threads.model was
  // validated the same way when written; ids of dynamic-catalog providers (pi, cursor, ...)
  // are not in the AgentModel union and are passed through unchanged by resolveModelId.
  const model = (params.model || thread.model || DEFAULT_MODEL) as AgentModel;
  // The automatic model keeps the provider of the last turn until the next one starts.
  const requested = isAutoModel(model) ? undefined : params.provider;
  return { provider: requested || thread.provider || DEFAULT_PROVIDER, model };
}

/** True when the caller supplied a value that differs from the stored one. */
function isChanged(next: string | undefined, current: string | null | undefined): boolean {
  return !!(next && next !== current);
}

/**
 * The change of model and provider, which drops the session: the old one is
 * incompatible. The automatic model keeps both the provider and its session:
 * what a turn runs on is chosen when it starts (`agent-startup/auto-model.ts`),
 * which also moves the thread to another provider.
 */
function agentUpdates(params: SettingParams, thread: SettingThread): RuntimeThreadUpdate {
  const model = isChanged(params.model, thread.model) ? { model: params.model } : null;
  if (isAutoModel(params.model ?? thread.model)) return { ...model };
  const provider = isChanged(params.provider, thread.provider)
    ? { provider: params.provider }
    : null;
  if (!thread.sessionId || (!model && !provider)) return { ...model, ...provider };
  const contextRecoveryReason = provider ? 'provider_changed' : 'model_changed';
  return { ...model, ...provider, sessionId: null, contextRecoveryReason };
}

/** Collect permission mode, model, provider, and baseBranch changes. */
function collectThreadSettingUpdates(
  params: SettingParams,
  thread: SettingThread,
): RuntimeThreadUpdate {
  const updates = agentUpdates(params, thread);
  if (isChanged(params.permissionMode, thread.permissionMode)) {
    updates.permissionMode = params.permissionMode;
  }
  if (isChanged(params.baseBranch, thread.baseBranch)) {
    updates.baseBranch = params.baseBranch;
  }
  return updates;
}

/** Persist permission mode, model, provider, and baseBranch if they changed. */
export async function applyThreadSettingChanges(
  params: SettingParams,
  thread: SettingThread,
): Promise<void> {
  const updates = collectThreadSettingUpdates(params, thread);
  if (Object.keys(updates).length === 0) return;
  await tm.updateThread(params.threadId, updates);
  emitAgentSelection(thread.userId ?? params.userId, params.threadId, updates);
}
