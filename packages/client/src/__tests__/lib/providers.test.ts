import { describe, test, expect } from 'bun:test';

import {
  PROVIDERS,
  PROVIDER_MODELS,
  ALL_MODELS,
  getModelOptions,
  getAllModelOptions,
  getUnifiedModelOptions,
  filterVisibleModelGroups,
  isPromptModelConfigurable,
  getContextWindow,
  parseUnifiedModel,
  getEffortLevels,
  normalizeEffort,
  withAutoModel,
} from '@/lib/providers';

/** Mock translation function — returns the key itself (simulating missing i18n). */
const tPassthrough = (key: string) => key;

/** Mock translation function — returns a "translated" label. */
const tTranslated = (key: string) => {
  const map: Record<string, string> = {
    'thread.model.haiku': 'Haiku 4.5 (translated)',
    'thread.model.sonnet': 'Sonnet 4.5 (translated)',
    'thread.model.opus': 'Opus 4.6 (translated)',
  };
  return map[key] ?? key;
};

// ── Constants ────────────────────────────────────────────────────

describe('PROVIDERS', () => {
  test('contains claude, codex, and no retired provider', () => {
    const values = PROVIDERS.map((p) => p.value);
    expect(values).toContain('claude');
    expect(values).toContain('codex');
    expect(values).not.toContain('gemini');
  });
});

describe('PROVIDER_MODELS', () => {
  test('has models for each provider', () => {
    for (const p of PROVIDERS) {
      expect(PROVIDER_MODELS[p.value]).toBeDefined();
      expect(PROVIDER_MODELS[p.value].length).toBeGreaterThan(0);
    }
  });

  test('each model has required fields', () => {
    for (const models of Object.values(PROVIDER_MODELS)) {
      for (const m of models) {
        expect(m.value).toBeTruthy();
        expect(m.fallback).toBeTruthy();
        expect(m.contextWindow).toBeGreaterThan(0);
      }
    }
  });
});

describe('ALL_MODELS', () => {
  test('is a flattened array of all provider models', () => {
    const expected = Object.values(PROVIDER_MODELS).flat().length;
    expect(ALL_MODELS).toHaveLength(expected);
  });
});

// ── getModelOptions ──────────────────────────────────────────────

describe('getModelOptions', () => {
  test('returns models for claude provider', () => {
    const options = getModelOptions('claude', tPassthrough);
    expect(options.length).toBeGreaterThan(0);
    expect(options.some((o) => o.value === 'sonnet')).toBe(true);
  });

  test('falls back to fallback label when i18n key not translated', () => {
    const options = getModelOptions('claude', tPassthrough);
    // tPassthrough returns the key itself which starts with "thread.model."
    // So it should use the fallback
    for (const opt of options) {
      expect(opt.label).not.toContain('thread.model.');
    }
  });

  test('uses translated label when available', () => {
    const options = getModelOptions('claude', tTranslated);
    const haiku = options.find((o) => o.value === 'haiku');
    expect(haiku!.label).toBe('Haiku 4.5 (translated)');
  });

  test('falls back to claude models for unknown provider', () => {
    const options = getModelOptions('unknown', tPassthrough);
    const claudeOptions = getModelOptions('claude', tPassthrough);
    expect(options).toEqual(claudeOptions);
  });
});

// ── getAllModelOptions ────────────────────────────────────────────

describe('getAllModelOptions', () => {
  test('returns all models across all providers', () => {
    const options = getAllModelOptions(tPassthrough);
    expect(options.length).toBe(ALL_MODELS.length);
  });
});

// ── getUnifiedModelOptions ───────────────────────────────────────

describe('getUnifiedModelOptions', () => {
  test('returns groups for each provider', () => {
    const groups = getUnifiedModelOptions(tPassthrough);
    expect(groups).toHaveLength(PROVIDERS.length);
  });

  test('each model has provider:model combined value', () => {
    const groups = getUnifiedModelOptions(tPassthrough);
    for (const group of groups) {
      for (const model of group.models) {
        expect(model.value).toContain(':');
        expect(model.value.startsWith(group.provider + ':')).toBe(true);
      }
    }
  });

  test('model objects include provider metadata', () => {
    const groups = getUnifiedModelOptions(tPassthrough);
    const claudeGroup = groups.find((g) => g.provider === 'claude')!;
    const sonnet = claudeGroup.models.find((m) => m.model === 'sonnet')!;
    expect(sonnet.provider).toBe('claude');
    expect(sonnet.providerLabel).toBe('Claude');
    expect(sonnet.value).toBe('claude:sonnet');
  });
});

// ── filterVisibleModelGroups ─────────────────────────────────────

describe('filterVisibleModelGroups', () => {
  test('hides models listed in hiddenPromptModels', () => {
    const groups = getUnifiedModelOptions(tPassthrough);
    const filtered = filterVisibleModelGroups(groups, ['claude:haiku', 'codex:gpt-5.4']);
    const claudeGroup = filtered.find((g) => g.provider === 'claude')!;
    expect(claudeGroup.models.some((m) => m.value === 'claude:haiku')).toBe(false);
    const codexGroup = filtered.find((g) => g.provider === 'codex')!;
    expect(codexGroup.models.some((m) => m.value === 'codex:gpt-5.4')).toBe(false);
  });

  test('keeps pinned model visible even when hidden', () => {
    const groups = getUnifiedModelOptions(tPassthrough);
    const filtered = filterVisibleModelGroups(groups, ['claude:haiku'], 'claude:haiku');
    const claudeGroup = filtered.find((g) => g.provider === 'claude')!;
    expect(claudeGroup.models.some((m) => m.value === 'claude:haiku')).toBe(true);
  });

  test('always keeps status placeholder models', () => {
    const groups = [
      {
        provider: 'pi',
        providerLabel: 'Pi',
        models: [
          { value: 'pi:default', label: 'Default' },
          { value: 'pi:__loading__', label: 'Loading…' },
        ],
      },
    ];
    const filtered = filterVisibleModelGroups(groups, ['pi:default']);
    expect(filtered[0].models.map((m) => m.value)).toEqual(['pi:__loading__']);
  });

  // Regression: a failed model listing left Antigravity with its default alone,
  // hidden on first run, and the provider vanished from the picker.
  test('keeps an installed provider whose models could not be listed', () => {
    const group = {
      provider: 'antigravity',
      providerLabel: 'Antigravity',
      models: [{ value: 'antigravity:default', label: 'Default' }],
    };
    const hidden = ['antigravity:default'];
    expect(filterVisibleModelGroups([group], hidden)).toEqual([]);
    const failed = { ...group, modelsProblem: 'not-loaded' as const };
    expect(filterVisibleModelGroups([failed], hidden)).toEqual([failed]);
  });

  test('a provider the user hid stays hidden when its models could not be listed', () => {
    const cursor = {
      provider: 'cursor',
      providerLabel: 'Cursor',
      models: [{ value: 'cursor:default', label: 'Default' }],
      modelsProblem: 'signed-out' as const,
    };
    expect(filterVisibleModelGroups([cursor], ['cursor:default'])).toEqual([]);
  });
});

describe('isPromptModelConfigurable', () => {
  test('returns false for status placeholders', () => {
    expect(isPromptModelConfigurable('pi:__loading__')).toBe(false);
    expect(isPromptModelConfigurable('cursor:__configure__')).toBe(false);
  });

  test('returns true for normal models', () => {
    expect(isPromptModelConfigurable('claude:sonnet')).toBe(true);
  });
});

// ── getEffortLevels ─────────────────────────────────────────────

describe('getEffortLevels', () => {
  test('exposes max for supported Codex models', () => {
    expect(getEffortLevels('gpt-6.1-sol', 'codex').map((e) => e.value)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(getEffortLevels('gpt-6-astra', 'codex').map((e) => e.value)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(getEffortLevels('gpt-5.6-sol', 'codex').map((e) => e.value)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(getEffortLevels('gpt-5.6-terra', 'codex').map((e) => e.value)).toContain('max');
    expect(getEffortLevels('gpt-5.5', 'codex').map((e) => e.value)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
  });

  test('exposes Pi thinking levels through the shared effort picker', () => {
    expect(getEffortLevels('default', 'pi').map((e) => e.value)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
  });

  test('offers xhigh only to the Grok models that take it', () => {
    const levels = (model: string) => getEffortLevels(model, 'grok').map((e) => e.value);
    expect(levels('grok-4.6')).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(levels('grok-4.5')).toEqual(['low', 'medium', 'high']);
  });

  test('returns no effort levels for providers without effort support', () => {
    expect(getEffortLevels('gemini-2.5-pro', 'gemini')).toEqual([]);
  });

  test.each(['sonnet-5.6', 'haiku-5.5'])('offers every effort level to %s', (model) => {
    expect(getEffortLevels(model, 'claude').map((e) => e.value)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
  });

  test('gates claude xhigh and max by model support', () => {
    expect(getEffortLevels('sonnet', 'claude').map((e) => e.value)).toEqual([
      'low',
      'medium',
      'high',
    ]);
    expect(getEffortLevels('opus-4.8', 'claude').map((e) => e.value)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(getEffortLevels('opus-5', 'claude').map((e) => e.value)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
  });
});

describe('normalizeEffort', () => {
  test('preserves supported values and falls back to high', () => {
    expect(normalizeEffort('opus-4.8', 'claude', 'xhigh')).toBe('xhigh');
    expect(normalizeEffort('sonnet', 'claude', 'xhigh')).toBe('high');
  });

  test('returns an empty value when the model does not support thinking levels', () => {
    expect(normalizeEffort('gemini-2.5-pro', 'gemini', 'high')).toBe('');
  });
});

// ── getContextWindow ─────────────────────────────────────────────

describe('getContextWindow', () => {
  test('returns correct context window for claude haiku', () => {
    expect(getContextWindow('claude', 'haiku')).toBe(200_000);
  });

  test('returns correct context window for GPT-5.6 Codex models', () => {
    expect(getContextWindow('codex', 'gpt-5.6-luna')).toBe(272_000);
  });

  test('returns default 200k for unknown provider', () => {
    expect(getContextWindow('unknown', 'whatever')).toBe(200_000);
  });

  test('returns default 200k for unknown model in known provider', () => {
    expect(getContextWindow('claude', 'unknown-model')).toBe(200_000);
  });
});

// ── parseUnifiedModel ────────────────────────────────────────────

describe('parseUnifiedModel', () => {
  test('parses provider:model format', () => {
    expect(parseUnifiedModel('claude:sonnet')).toEqual({ provider: 'claude', model: 'sonnet' });
  });

  test('handles gemini models with multiple colons in name', () => {
    // Only splits on first colon
    expect(parseUnifiedModel('gemini:gemini-2.5-flash')).toEqual({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
    });
  });

  test('defaults to claude provider when no colon', () => {
    expect(parseUnifiedModel('sonnet')).toEqual({ provider: 'claude', model: 'sonnet' });
  });

  test('handles empty string', () => {
    expect(parseUnifiedModel('')).toEqual({ provider: 'claude', model: '' });
  });
});

describe('withAutoModel', () => {
  const labels = { group: 'Auto', option: 'Experimental' };
  const group = (provider: string, disabled?: boolean) => ({
    provider,
    providerLabel: provider,
    models: [],
    disabled,
    disabledReason: disabled ? ('no-runner' as const) : undefined,
  });

  test('it is a group of its own, last, and keeps the thread’s provider', () => {
    const groups = withAutoModel([group('claude'), group('codex', true)], 'codex', labels);
    expect(groups.map((each) => each.provider)).toEqual(['claude', 'codex', 'funny-auto']);
    expect(groups.at(-1)).toMatchObject({
      disabled: false,
      models: [{ value: 'codex:funny-auto', label: 'Experimental' }],
    });
  });

  test('it cannot be picked when nothing can run', () => {
    const groups = withAutoModel([group('claude', true)], 'claude', labels);
    expect(groups.at(-1)).toMatchObject({ disabled: true, disabledReason: 'no-runner' });
  });

  test('hiding the models of the only installed provider does not take it away', () => {
    const visible = [group('claude', true)];
    const installed = [...visible, group('codex')];
    expect(withAutoModel(visible, 'codex', labels, installed).at(-1)?.disabled).toBe(false);
  });
});
