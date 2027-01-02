/**
 * The effort (reasoning) levels a provider + model accepts, in the words the
 * clients show ("Medium", "Extra High"). Shared by the web client and the native
 * client, so both offer the same levels for the same model.
 */

import { isAutoModel } from './models.js';
import { getProviderDescriptor } from './provider-descriptors.js';

export interface EffortConfig {
  value: string;
  label: string;
  description: string;
}

export const EFFORT_LEVELS: EffortConfig[] = [
  { value: 'low', label: 'Low', description: 'Minimal thinking — fastest' },
  { value: 'medium', label: 'Medium', description: 'Balanced speed and quality' },
  { value: 'high', label: 'High', description: 'Deep reasoning (default)' },
  {
    value: 'xhigh',
    label: 'Extra High',
    description: 'Long-horizon agentic work — Opus 4.7 / 4.8',
  },
  { value: 'max', label: 'Max', description: 'Frontier reasoning — highest cost' },
];

// Claude models that support effort beyond low/medium/high.
// Keys are the friendly model names from `@funny/shared` models registry.
const CLAUDE_MODELS_WITH_XHIGH = new Set<string>([
  'opus-4.7',
  'opus-4.8',
  'opus-5',
  'opus-5.5',
  'opus-5.6',
  'sonnet-5.6',
  'haiku-5.5',
]);
const CLAUDE_MODELS_WITH_MAX = new Set<string>([
  'opus-4.7',
  'opus-4.8',
  'opus-5',
  'opus-5.5',
  'opus-5.6',
  'sonnet-5.6',
  'haiku-5.5',
  'opus',
  'sonnet-4.6',
]);
const CODEX_MODELS_WITH_MAX = new Set([
  'gpt-6.3-astra',
  'gpt-6.2-sol',
  'gpt-6.2-astra',
  'gpt-6.1-sol',
  'gpt-6.1-terra',
  'gpt-6-astra',
  'gpt-6-sol',
  'gpt-6-luna',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
]);

/** Grok models that stop at high; the others also take xhigh. */
const GROK_MODELS_WITHOUT_XHIGH = new Set(['grok-4.5']);

/** Get available effort levels for a given provider + model. Returns empty array if not supported. */
export function getEffortLevels(model: string, provider?: string): EffortConfig[] {
  // Its turns run on any provider: the runner fits the level to the model it gets.
  if (isAutoModel(model)) return [...EFFORT_LEVELS];
  if (provider && !getProviderDescriptor(provider)?.capabilities.effort) return [];
  if (provider === 'codex') {
    return EFFORT_LEVELS.filter((e) => {
      if (e.value === 'max') return CODEX_MODELS_WITH_MAX.has(model);
      return true;
    });
  }
  if (provider !== 'claude') {
    const xhigh = !(provider === 'grok' && GROK_MODELS_WITHOUT_XHIGH.has(model));
    return EFFORT_LEVELS.filter((e) => e.value !== 'max' && (e.value !== 'xhigh' || xhigh));
  }
  return EFFORT_LEVELS.filter((e) => {
    if (e.value === 'xhigh') return CLAUDE_MODELS_WITH_XHIGH.has(model);
    if (e.value === 'max') return CLAUDE_MODELS_WITH_MAX.has(model);
    return true;
  });
}

/**
 * Keep a preferred effort valid for the selected provider/model.
 * Unsupported models intentionally resolve to an empty value so request
 * builders omit the effort field.
 */
export function normalizeEffort(
  model: string,
  provider: string | undefined,
  preferred?: string | null,
): string {
  const levels = getEffortLevels(model, provider);
  if (levels.length === 0) return '';
  if (preferred && levels.some((level) => level.value === preferred)) return preferred;
  return levels.find((level) => level.value === 'high')?.value ?? levels[0]?.value ?? '';
}
