/**
 * Client-facing provider and model configuration.
 *
 * Thin adapter over the shared MODEL_REGISTRY (see @funny/shared/models).
 * All provider/model lists, context windows, and i18n keys live in
 * @funny/shared — this file only adds client concerns (translation
 * function, unified `provider:model` keys, effort availability).
 */

import type { AgentProvider } from '@funny/shared';
import { AUTO_MODEL, DEFAULT_MODEL, MODEL_REGISTRY, PROVIDER_LABELS } from '@funny/shared/models';

export interface ProviderConfig {
  value: AgentProvider;
  label: string;
}

export interface ModelConfig {
  value: string;
  /** i18n key under `thread.model.*` */
  i18nKey: string;
  /** Fallback label if i18n is not available */
  fallback: string;
  /** Context window size in tokens */
  contextWindow: number;
}

// ── Providers ──────────────────────────────────────────────────

// SAFETY: Object.keys of the MODEL_REGISTRY object literal returns exactly its
// own keys, so each is a keyof typeof MODEL_REGISTRY.
const REGISTRY_PROVIDERS = Object.keys(MODEL_REGISTRY) as (keyof typeof MODEL_REGISTRY)[];

export const PROVIDERS: ProviderConfig[] = REGISTRY_PROVIDERS.map((value) => ({
  value,
  label: PROVIDER_LABELS[value] ?? value,
}));

// ── Models per provider (derived from shared registry) ─────────

export const PROVIDER_MODELS: Record<string, ModelConfig[]> = Object.fromEntries(
  REGISTRY_PROVIDERS.map((provider) => [
    provider,
    Object.entries(MODEL_REGISTRY[provider]).map(([value, def]) => ({
      value,
      i18nKey: def.i18nKey,
      fallback: def.label,
      contextWindow: def.contextWindow,
    })),
  ]),
);

/** All models across all providers (flattened). */
export const ALL_MODELS: ModelConfig[] = Object.values(PROVIDER_MODELS).flat();

function translateOrFallback(t: (key: string) => string, m: ModelConfig): string {
  const translated = t(`thread.model.${m.i18nKey}`);
  return translated.startsWith('thread.model.') ? m.fallback : translated;
}

/**
 * Get models for a provider as `{ value, label }` pairs using a translation function.
 * Falls back to the hardcoded label if the i18n key is missing.
 */
export function getModelOptions(
  provider: string,
  t: (key: string) => string,
): { value: string; label: string }[] {
  const models = PROVIDER_MODELS[provider] ?? PROVIDER_MODELS.claude;
  return models.map((m) => ({ value: m.value, label: translateOrFallback(t, m) }));
}

/**
 * Get all models across all providers as `{ value, label }` pairs.
 */
export function getAllModelOptions(t: (key: string) => string): { value: string; label: string }[] {
  return ALL_MODELS.map((m) => ({ value: m.value, label: translateOrFallback(t, m) }));
}

export interface UnifiedModelOption {
  /** Combined key: `provider:model` */
  value: string;
  label: string;
  provider: string;
  providerLabel: string;
  model: string;
}

/**
 * Get all models from all providers as a flat list with `provider:model` combined keys,
 * grouped by provider for display.
 */
export function getUnifiedModelOptions(
  t: (key: string) => string,
): { provider: string; providerLabel: string; models: UnifiedModelOption[] }[] {
  return PROVIDERS.map((p) => {
    const models = PROVIDER_MODELS[p.value] ?? [];
    return {
      provider: p.value,
      providerLabel: p.label,
      models: models.map((m) => ({
        value: `${p.value}:${m.value}`,
        label: translateOrFallback(t, m),
        provider: p.value,
        providerLabel: p.label,
        model: m.value,
      })),
    };
  });
}

/**
 * The groups with the automatic model as one of its own, last: the server picks
 * the provider of each turn, so it belongs to none. Its option carries
 * `provider`, the one the thread has now, which choosing it does not change.
 */
export function withAutoModel(
  groups: ModelSelectGroup[],
  provider: string,
  labels: { group: string; option: string },
  /** Every provider, those whose models the user hid from the picker too. */
  installed: ModelSelectGroup[] = groups,
): ModelSelectGroup[] {
  // It runs wherever any provider does.
  const unavailable = installed.every((group) => group.disabled) ? installed[0] : undefined;
  const auto: ModelSelectGroup = {
    provider: AUTO_MODEL,
    providerLabel: labels.group,
    models: [{ value: `${provider}:${AUTO_MODEL}`, label: labels.option }],
    disabled: !!unavailable,
    disabledReason: unavailable?.disabledReason,
  };
  return [...groups, auto];
}

// ── Effort levels ───────────────────────────────────────────────

export { EFFORT_LEVELS, getEffortLevels, normalizeEffort } from '@funny/shared/effort-levels';

const DEFAULT_CONTEXT_WINDOW = 200_000;

/** Get the context window size (in tokens) for a given provider + model. */
export function getContextWindow(provider: string, model: string): number {
  const models = PROVIDER_MODELS[provider];
  const found = models?.find((m) => m.value === model);
  return found?.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
}

/** A `provider:model` combined key, split into its parts. */
interface UnifiedModel {
  provider: string;
  model: string;
}

/** Parse a `provider:model` combined key back into its parts. */
export function parseUnifiedModel(combined: string): UnifiedModel {
  const idx = combined.indexOf(':');
  if (idx === -1) return { provider: 'claude', model: combined };
  return { provider: combined.slice(0, idx), model: combined.slice(idx + 1) };
}

/** Why a provider group is unavailable in the picker (model-picker-availability). */
export type ProviderUnavailableReason = 'not-installed' | 'no-runner' | 'sandbox-unsupported';

export interface ModelSelectGroup {
  provider: string;
  providerLabel: string;
  models: { value: string; label: string; disabled?: boolean }[];
  /** Set when the provider is active but cannot run — its models render greyed. */
  disabled?: boolean;
  disabledReason?: ProviderUnavailableReason;
  /** Set when an installed provider did not give its models: only its default is offered. */
  modelsProblem?: ProviderModelsProblem;
}

/** Why an installed provider's models could not be listed. It can still be picked. */
export type ProviderModelsProblem = 'signed-out' | 'not-loaded';

/**
 * Default models shown in the dropdown on first run. Only essential models
 * are visible — users can enable more from Settings > Models.
 */
export const DEFAULT_VISIBLE_MODELS: ReadonlySet<string> = new Set([
  // Core Claude models (most common)
  'claude:haiku',
  'claude:sonnet',
  `claude:${DEFAULT_MODEL}`,
  // Dynamic provider defaults
  'pi:default',
  'cursor:default',
]);

/** Status placeholders (loading, configure hints) are not user-toggleable. */
export function isPromptModelConfigurable(combinedKey: string): boolean {
  return !combinedKey.includes('__');
}

/**
 * Filter model groups for the prompt picker. Hidden models are omitted unless
 * they are the currently selected model (so the trigger still shows a label).
 *
 * A provider whose models could not be listed has only its default, hidden on
 * first run for most providers: it stays, so a failed listing does not take the
 * provider out of the picker without a word. A default that is visible on first
 * run was hidden by the user, and stays hidden.
 */
export function filterVisibleModelGroups(
  groups: ModelSelectGroup[],
  hiddenModels: readonly string[],
  pinnedModel?: string,
): ModelSelectGroup[] {
  const hidden = new Set(hiddenModels);
  return groups.flatMap((group) => {
    const filtered = {
      ...group,
      models: group.models.filter((model) => {
        if (!isPromptModelConfigurable(model.value)) return true;
        if (model.value === pinnedModel) return true;
        if (group.modelsProblem && !DEFAULT_VISIBLE_MODELS.has(model.value)) return true;
        return !hidden.has(model.value);
      }),
    };
    return filtered.models.length > 0 ? [filtered] : [];
  });
}
