import { describe, expect, test } from 'bun:test';

import { fitsEnvLimits, isRetryableSandboxError, resolveSandboxSize } from '../contract.js';
import { productionSandboxProviders } from '../provider-catalog.js';
import { fakeSandboxProviderEntry } from '../providers/fake/fake-provider.js';
import { createSandboxProviderRegistry } from '../registry.js';
import { expectOk } from '../testing/provider-contract.js';

describe('sandbox provider registry', () => {
  test('lists registered providers without exposing factories', () => {
    const registry = expectOk(createSandboxProviderRegistry([fakeSandboxProviderEntry()]));
    const [entry] = registry.list();
    expect(entry.id).toBe('fake');
    expect(entry.capabilities.sizes.length).toBeGreaterThan(0);
    expect('create' in entry).toBe(false);
  });

  test('rejects duplicate provider ids', () => {
    const result = createSandboxProviderRegistry([
      fakeSandboxProviderEntry(),
      fakeSandboxProviderEntry(),
    ]);
    expect(result.isErr() && result.error.kind).toBe('duplicate-provider');
  });

  test('unknown provider is not instantiable', () => {
    const registry = expectOk(createSandboxProviderRegistry([fakeSandboxProviderEntry()]));
    const result = registry.instantiate({ providerId: 'boat', credential: 'x', config: {} });
    expect(result.isErr() && result.error.kind).toBe('unknown-provider');
  });

  test('config is validated by the provider schema', () => {
    const registry = expectOk(createSandboxProviderRegistry([fakeSandboxProviderEntry()]));
    const result = registry.instantiate({
      providerId: 'fake',
      credential: 'fake-valid',
      config: { unexpected: true },
    });
    expect(result.isErr() && result.error.kind).toBe('invalid-config');
  });

  test('no provider lets a connection choose the address the server calls', () => {
    const registry = expectOk(productionSandboxProviders());
    for (const { id } of registry.list()) {
      expect(registry.instantiate({ providerId: id, credential: 'key', config: {} }).isOk()).toBe(
        true,
      );
      const result = registry.instantiate({
        providerId: id,
        credential: 'key',
        config: { apiBaseUrl: 'http://169.254.169.254/latest' },
      });
      // A connection saved before that says what to do.
      expect(result.isErr() && 'message' in result.error && result.error.message).toContain(
        'Remove the connection and add it again',
      );
      expect(result.isErr() && result.error.kind).toBe('invalid-config');
    }
  });

  test('instantiates a working provider', async () => {
    const registry = expectOk(createSandboxProviderRegistry([fakeSandboxProviderEntry()]));
    const provider = expectOk(
      registry.instantiate({ providerId: 'fake', credential: 'fake-valid', config: {} }),
    );
    expect((await provider.validate()).isOk()).toBe(true);
  });
});

describe('contract helpers', () => {
  const caps = fakeSandboxProviderEntry().capabilities;

  test('size falls back to the declared default and rejects unknown ids', () => {
    expect(resolveSandboxSize(caps)?.id).toBe('default');
    expect(resolveSandboxSize(caps, 'small')?.id).toBe('small');
    expect(resolveSandboxSize(caps, 'huge')).toBeUndefined();
  });

  test('env limits count vars and bytes', () => {
    expect(fitsEnvLimits(caps, { A: '1' })).toBe(true);
    expect(fitsEnvLimits(caps, { A: 'x'.repeat(64 * 1024) })).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`K${i}`, 'v']));
    expect(fitsEnvLimits(caps, many)).toBe(false);
  });

  test('only rate-limited and unavailable are retryable', () => {
    expect(isRetryableSandboxError({ kind: 'unavailable', message: '' })).toBe(true);
    expect(isRetryableSandboxError({ kind: 'rate-limited', message: '' })).toBe(true);
    expect(isRetryableSandboxError({ kind: 'quota', message: '' })).toBe(false);
    expect(isRetryableSandboxError({ kind: 'full', message: '' })).toBe(false);
    expect(isRetryableSandboxError({ kind: 'expired', message: '' })).toBe(false);
  });
});
