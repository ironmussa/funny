import { describe, expect, test } from 'bun:test';

import { CLAUDE_CODE_PINNED_VERSION, claudeCodeVersionMeets } from '../claude-code-version.js';
import {
  MODEL_REGISTRY,
  claudeModelMinClaudeCode,
  claudeModelsAbove,
  type ModelDefinition,
} from '../models.js';

const MODELS: Record<string, ModelDefinition> = {
  old: { id: 'claude-old', label: 'Old', contextWindow: 1, i18nKey: 'old' },
  'new-one': {
    id: 'claude-new-1',
    label: 'New',
    contextWindow: 1,
    i18nKey: 'new',
    minClaudeCode: '2.2.0',
  },
};

describe('the Claude Code a model needs', () => {
  test('is found by key and by full id', () => {
    expect(claudeModelMinClaudeCode('new-one', MODELS)).toBe('2.2.0');
    expect(claudeModelMinClaudeCode('claude-new-1', MODELS)).toBe('2.2.0');
  });

  test('is undefined for a model with no minimum and for an unknown model', () => {
    expect(claudeModelMinClaudeCode('old', MODELS)).toBeUndefined();
    expect(claudeModelMinClaudeCode('custom', MODELS)).toBeUndefined();
  });

  test('an old version drops the model, with the version it needs', () => {
    expect(claudeModelsAbove('2.1.400', MODELS)).toEqual([{ model: 'new-one', needs: '2.2.0' }]);
    expect(claudeModelsAbove('2.2.0', MODELS)).toEqual([]);
  });

  test('an unreadable version drops nothing', () => {
    expect(claudeModelsAbove(null, MODELS)).toEqual([]);
  });

  test('the pinned Claude Code runs every model funny offers', () => {
    expect(claudeModelsAbove(CLAUDE_CODE_PINNED_VERSION)).toEqual([]);
    for (const definition of Object.values<ModelDefinition>(MODEL_REGISTRY.claude)) {
      if (!definition.minClaudeCode) continue;
      expect(claudeCodeVersionMeets(CLAUDE_CODE_PINNED_VERSION, definition.minClaudeCode)).toBe(
        true,
      );
    }
  });
});
