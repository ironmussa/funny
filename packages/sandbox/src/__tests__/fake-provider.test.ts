import { describe, expect, test } from 'bun:test';

import {
  createFakeSandboxProvider,
  type FakeProviderOptions,
  type FakeSandboxProvider,
} from '../providers/fake/fake-provider.js';
import {
  runSandboxProviderContract,
  type ProviderContractHarness,
} from '../testing/provider-contract.js';
import { createProviderDoubles } from './test-helpers.js';

function harness(opts: FakeProviderOptions): ProviderContractHarness {
  const fakes = createProviderDoubles<FakeSandboxProvider>();
  const create = (credential: string) => {
    const provider = createFakeSandboxProvider(credential, opts);
    return fakes.track(provider, provider);
  };
  return {
    provider: () => create('fake-valid'),
    providerWithBadCredential: () => create('nope'),
    knownVersion: '0.0.0-test',
    expire: (p, handle) => fakes.of(p).expire(handle.sandboxId),
    refuseNext: (p, kind) => fakes.of(p).failNext({ kind, message: kind }),
  };
}

runSandboxProviderContract('fake (disk-preserving)', harness({ stopPreservesDisk: true }));
runSandboxProviderContract(
  'fake (ephemeral, no lifetime cap)',
  harness({ stopPreservesDisk: false, maxLifetimeMs: null }),
);

describe('fake provider test controls', () => {
  test('failNext injects one normalized error', async () => {
    const provider = createFakeSandboxProvider('fake-valid');
    provider.failNext({ kind: 'rate-limited', message: 'slow down', retryAfterMs: 5_000 });
    const first = await provider.validate();
    expect(first.isErr() && first.error.kind).toBe('rate-limited');
    expect((await provider.validate()).isOk()).toBe(true);
  });
});

describe('fake provider plan', () => {
  const machine = (key: string) => ({
    ownerKey: key,
    sizeId: 'default',
    env: {},
    idempotencyKey: key,
  });

  test('a full plan refuses creates and wakes until a machine stops', async () => {
    const provider = createFakeSandboxProvider('fake-valid', { plan: { maxRunning: 1 } });
    const first = (await provider.create(machine('a')))._unsafeUnwrap();
    const refused = await provider.create(machine('b'));
    expect(refused.isErr() && refused.error.kind).toBe('full');
    // The refusal made nothing, and a repeated key is still the first machine.
    expect(provider.sandboxes.size).toBe(1);
    expect((await provider.create(machine('a')))._unsafeUnwrap()).toEqual(first);

    (await provider.stop(first))._unsafeUnwrap();
    (await provider.create(machine('b')))._unsafeUnwrap();
    const wake = await provider.resume(first);
    expect(wake.isErr() && wake.error.kind).toBe('full');
  });

  test('creates and wakes share the starts of a minute, and the refusal says how long', async () => {
    let now = 0;
    const provider = createFakeSandboxProvider('fake-valid', {
      plan: { startsPerMinute: 2 },
      now: () => now,
    });
    const first = (await provider.create(machine('a')))._unsafeUnwrap();
    (await provider.stop(first))._unsafeUnwrap();
    now = 20_000;
    (await provider.resume(first))._unsafeUnwrap();
    const refused = await provider.create(machine('b'));
    expect(refused.isErr() && refused.error).toMatchObject({
      kind: 'rate-limited',
      retryAfterMs: 40_000,
    });
    now = 60_000;
    expect((await provider.create(machine('b'))).isOk()).toBe(true);
    expect(provider.starts).toEqual([0, 20_000, 60_000]);
    expect(provider.refusals).toEqual(['rate-limited']);
  });
});

describe('fake sandbox provider exec', () => {
  test('runs the commands with the exec option, only while the sandbox runs', async () => {
    const ran: string[] = [];
    const provider = createFakeSandboxProvider('fake-valid', {
      exec: (sandboxId, command) => {
        ran.push(`${sandboxId}: ${command}`);
        return { exitCode: 3, stdout: 'out', stderr: '' };
      },
    });
    const handle = (
      await provider.create({ ownerKey: 'o', sizeId: 'default', env: {}, idempotencyKey: 'k' })
    )._unsafeUnwrap();
    const result = (await provider.exec(handle, 'echo hi'))._unsafeUnwrap();
    expect(result).toEqual({ exitCode: 3, stdout: 'out', stderr: '' });
    expect(ran).toEqual([`${handle.sandboxId}: echo hi`]);

    (await provider.stop(handle))._unsafeUnwrap();
    expect((await provider.exec(handle, 'echo again')).isErr()).toBe(true);
    expect(ran).toHaveLength(1);
  });
});
