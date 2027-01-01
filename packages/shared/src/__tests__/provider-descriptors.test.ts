import { describe, expect, test } from 'bun:test';

import { getDefaultModel, MODEL_REGISTRY, PROVIDER_LABELS, resolveModelId } from '../models.js';
import {
  DYNAMIC_MODEL_PROVIDER_IDS,
  getProviderDescriptor,
  hasDynamicCatalog,
  PROVIDER_DESCRIPTORS,
  PROVIDER_IDS,
} from '../provider-descriptors.js';
import { ACP_MANIFESTS } from '../provider-manifests.js';

test('every bundled ACP manifest has a descriptor of its own', () => {
  for (const manifest of Object.values(ACP_MANIFESTS)) {
    const descriptor = getProviderDescriptor(manifest.id);
    expect(descriptor?.label).toBe(manifest.label);
    expect(descriptor?.setup.binary).toBe(manifest.spawn.command);
    expect(descriptor?.setup.binEnvVars).toEqual(manifest.spawn.binEnvVars);
  }
});

describe.each(PROVIDER_IDS)('%s', (id) => {
  test('its default model is in its catalog', () => {
    expect(Object.keys(MODEL_REGISTRY[id])).toContain(getDefaultModel(id));
  });

  test('has a label', () => {
    expect(PROVIDER_LABELS[id]).toBe(PROVIDER_DESCRIPTORS[id].label);
  });

  test('takes an id of a model funny does not list only when its catalog is dynamic', () => {
    const resolve = () => resolveModelId(id, 'discovered/model' as never);
    if (hasDynamicCatalog(id)) expect(resolve()).toBe('discovered/model' as never);
    else expect(resolve).toThrow('Unknown');
  });
});

test('the providers asked for their models are the ones with a dynamic catalog', () => {
  expect([...DYNAMIC_MODEL_PROVIDER_IDS]).toEqual([
    'pi',
    'cursor',
    'opencode',
    'antigravity',
    'grok',
  ]);
});

test('an unknown provider has no descriptor, inherited object members included', () => {
  for (const id of ['my-agent', 'llm-api', 'gemini', 'constructor', '__proto__']) {
    expect(getProviderDescriptor(id)).toBeUndefined();
    expect(hasDynamicCatalog(id)).toBe(false);
  }
});
