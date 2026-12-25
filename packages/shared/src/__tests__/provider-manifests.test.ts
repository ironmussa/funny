import { describe, expect, test } from 'bun:test';

import { PROVIDER_KEY_REGISTRY } from '../models.js';
import { ACP_MANIFESTS, getManifest } from '../provider-manifests.js';

describe('getManifest', () => {
  test('finds a bundled ACP manifest by its provider id', () => {
    expect(getManifest('gemini')).toBe(ACP_MANIFESTS.gemini);
  });

  test('returns undefined for an unknown provider id', () => {
    expect(getManifest('no-such-provider')).toBeUndefined();
  });

  test('does not answer with an inherited object member', () => {
    for (const id of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      expect(getManifest(id)).toBeUndefined();
    }
  });
});

test('every provider key a manifest names can be saved, and is delivered to that provider', () => {
  for (const { id, auth } of Object.values(ACP_MANIFESTS)) {
    if (!('providerKeyId' in auth) || !auth.providerKeyId) continue;
    const key = PROVIDER_KEY_REGISTRY.find((entry) => entry.id === auth.providerKeyId);
    expect(key?.requiredByProviders).toContain(id);
  }
});
