/**
 * The settings a follow-up may change on its thread (permission mode, model,
 * provider, base branch): persisted, and the browser told of a provider or
 * model switch.
 */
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

/** True when the caller supplied a value that differs from the stored one. */
function isChanged(next: string | undefined, current: string | null | undefined): boolean {
  return !!(next && next !== current);
}

/** Collect permission mode, model, provider, and baseBranch changes. */
function collectThreadSettingUpdates(
  params: SettingParams,
  thread: SettingThread,
): RuntimeThreadUpdate {
  const updates: RuntimeThreadUpdate = {};
  const modelChanged = isChanged(params.model, thread.model);
  const providerChanged = isChanged(params.provider, thread.provider);

  if (isChanged(params.permissionMode, thread.permissionMode)) {
    updates.permissionMode = params.permissionMode;
  }
  if (modelChanged) {
    updates.model = params.model;
  }
  if (providerChanged) {
    updates.provider = params.provider;
  }
  if (isChanged(params.baseBranch, thread.baseBranch)) {
    updates.baseBranch = params.baseBranch;
  }
  // Clear sessionId when model or provider changes — the old session is incompatible
  if ((modelChanged || providerChanged) && thread.sessionId) {
    updates.sessionId = null;
    updates.contextRecoveryReason = providerChanged ? 'provider_changed' : 'model_changed';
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
