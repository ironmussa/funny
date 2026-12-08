/**
 * What the composer's toolbar offers for a thread: its provider's models (the
 * web's model selector, "Claude · Opus 5.5") and the permission modes
 * ("Auto Edit"), in the web client's words.
 */

import type { AgentModel, AgentProvider, EffortLevel, PermissionMode } from '@funny/shared';
import { getEffortLevels, normalizeEffort } from '@funny/shared/effort-levels';
import { getProviderModelsWithLabels, PROVIDER_LABELS } from '@funny/shared/models';

const PERMISSION_MODE_LABELS = new Map<PermissionMode, string>([
  ['plan', 'Plan Mode'],
  ['auto', 'Auto Mode'],
  ['autoEdit', 'Auto Edit'],
  ['confirmEdit', 'Ask Before Edits'],
  ['ask', 'Ask'],
]);

export function composerProviderLabel(provider: AgentProvider | undefined): string | null {
  if (!provider) return null;
  return PROVIDER_LABELS[provider] ?? provider;
}

/** The modes the composer offers, in the web's order. */
export function composerModeOptions(): Array<{ value: PermissionMode; label: string }> {
  return [...PERMISSION_MODE_LABELS].map(([value, label]) => ({ value, label }));
}

/**
 * The models the composer offers for a thread: its provider's models. A model
 * the registry does not list (the thread's own, from a newer server) stays
 * selectable under its own name.
 */
export function composerModelOptions(
  provider: AgentProvider | undefined,
  current: AgentModel | undefined,
): Array<{ value: AgentModel; label: string }> {
  const models = provider ? getProviderModelsWithLabels(provider) : [];
  if (current && !models.some((model) => model.value === current))
    return [...models, { value: current, label: current }];
  return models;
}

export function isPermissionMode(value: string): value is PermissionMode {
  return [...PERMISSION_MODE_LABELS.keys()].some((mode) => mode === value);
}

const EFFORT_LEVELS_IN_ORDER: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];

function asEffortLevel(value: string | null | undefined): EffortLevel | undefined {
  return EFFORT_LEVELS_IN_ORDER.find((level) => level === value);
}

/** The thinking levels a model accepts (the web's "· Medium"); none for a provider without them. */
export function composerEffortOptions(
  provider: AgentProvider | undefined,
  model: AgentModel | undefined,
): Array<{ value: EffortLevel; label: string }> {
  if (!model) return [];
  return getEffortLevels(model, provider).flatMap((level) => {
    const value = asEffortLevel(level.value);
    return value ? [{ value, label: level.label }] : [];
  });
}

/**
 * The thinking level the composer uses: the preferred one (the user's pick, or
 * the thread's last message) when the model accepts it, else the model's
 * default, as the web composer does (`normalizeEffort`).
 */
export function composerEffort(
  provider: AgentProvider | undefined,
  model: AgentModel | undefined,
  preferred: string | null | undefined,
): EffortLevel | undefined {
  if (!model) return undefined;
  return asEffortLevel(normalizeEffort(model, provider, preferred));
}

export function isEffortLevel(value: string): value is EffortLevel {
  return asEffortLevel(value) !== undefined;
}
