import { describe, expect, test } from 'bun:test';

import {
  composerEffort,
  composerEffortOptions,
  composerModelOptions,
  composerModeOptions,
  composerProviderLabel,
  isEffortLevel,
  isPermissionMode,
} from '../composer-labels';

describe('native composer options', () => {
  test('names the provider in the web selector words', () => {
    expect(composerProviderLabel('claude')).toBe('Claude');
    expect(composerProviderLabel(undefined)).toBeNull();
  });

  test('offers the provider models, keeping a model the registry does not list', () => {
    const claude = composerModelOptions('claude', 'opus');
    expect(claude.find((option) => option.value === 'opus')?.label).toMatch(/^Opus/);
    expect(claude.every((option) => option.label.length > 0)).toBeTrue();
    expect(composerModelOptions(undefined, undefined)).toEqual([]);
  });

  test('offers the permission modes in the web words and order', () => {
    expect(composerModeOptions().map((option) => option.label)).toEqual([
      'Plan Mode',
      'Auto Mode',
      'Auto Edit',
      'Ask Before Edits',
      'Ask',
    ]);
    expect(isPermissionMode('autoEdit')).toBeTrue();
    expect(isPermissionMode('bypassPermissions')).toBeFalse();
  });

  test('offers the thinking levels the model accepts, in the web words', () => {
    expect(composerEffortOptions('claude', 'opus-5.5').map((option) => option.label)).toEqual([
      'Low',
      'Medium',
      'High',
      'Extra High',
      'Max',
    ]);
    // An older Claude model has no Extra High.
    expect(
      composerEffortOptions('claude', 'sonnet-4.6').some((option) => option.value === 'xhigh'),
    ).toBeFalse();
    expect(composerEffortOptions('claude', undefined)).toEqual([]);
    expect(isEffortLevel('medium')).toBeTrue();
    expect(isEffortLevel('extreme')).toBeFalse();
  });

  test('keeps a thinking level the model accepts, and falls back to the model default', () => {
    expect(composerEffort('claude', 'opus-5.5', 'medium')).toBe('medium');
    expect(composerEffort('claude', 'opus-5.5', undefined)).toBe('high');
    // Extra High is not offered for this model, so the default replaces it.
    expect(composerEffort('claude', 'sonnet-4.6', 'xhigh')).toBe('high');
    expect(composerEffort('claude', undefined, 'medium')).toBeUndefined();
  });
});
