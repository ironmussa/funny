import { describe, expect, test } from 'bun:test';

import type { SandboxError } from '../contract.js';
import { productionSandboxProviders } from '../provider-catalog.js';
import {
  createRailwayProvider,
  railwaySandboxName,
  railwayTemplateName,
} from '../providers/railway/railway-provider.js';
import { linuxStartCommand } from '../runner-install-script.js';
import { expectOk, runSandboxProviderContract } from '../testing/provider-contract.js';
import { createRailwayApiFake, ENVIRONMENT_ID, VALID_TOKEN } from './railway-api-fake.js';

// One fake API per provider so every contract test starts clean.
const providerWith = (token = VALID_TOKEN, config: Record<string, unknown> = {}) => {
  const api = createRailwayApiFake();
  const connect = () =>
    createRailwayProvider(token, config, {
      apiBaseUrl: 'https://railway.test',
      fetch: api.fetch,
      sleep: async () => {},
      pollMs: 1,
    });
  return Object.assign(connect(), { api, connect });
};

const REQUEST = { ownerKey: 't1', sizeId: 'default', env: {}, idempotencyKey: 't1:0' };

const withSandbox = async () => {
  const provider = providerWith();
  const handle = expectOk(await provider.create(REQUEST));
  return { provider, handle, sandbox: provider.api.sandboxes.get(handle.sandboxId)! };
};

runSandboxProviderContract('railway (emulated API)', {
  provider: () => providerWith(),
  providerWithBadCredential: () => providerWith('wrong'),
  knownVersion: '0.0.0-test',
});

describe('railway create', () => {
  test('is in the production catalog', () => {
    expect(expectOk(productionSandboxProviders()).has('railway')).toBe(true);
  });

  test('sends the checkpoint, size, isolation and idle rules', async () => {
    const provider = providerWith();
    const template = expectOk(await provider.resolveTemplate('0.0.0-test'));
    const handle = expectOk(
      await provider.create({ ...REQUEST, template, env: { TEAM_SERVER_URL: 'https://f.test' } }),
    );
    expect(provider.api.sandboxes.get(handle.sandboxId)!.input).toEqual({
      environmentId: ENVIRONMENT_ID,
      name: railwaySandboxName(REQUEST),
      template: { name: 'funny-runner-0.0.0-test' },
      resources: { cpu: 4, memoryGB: 8 },
      variables: { TEAM_SERVER_URL: 'https://f.test' },
      networkIsolation: 'ISOLATED',
      destroyAfterIdleMinutes: 0,
      sleepAfterIdleMinutes: 5,
    });
  });

  test('names are valid, stable per key and different per key', () => {
    const long = { ownerKey: 'á b/'.repeat(30), idempotencyKey: 'k' };
    expect(railwaySandboxName(long)).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/);
    expect(railwaySandboxName(REQUEST)).toBe(railwaySandboxName({ ...REQUEST }));
    expect(railwaySandboxName({ ...REQUEST, idempotencyKey: 't1:1' })).not.toBe(
      railwaySandboxName(REQUEST),
    );
    expect(railwayTemplateName('x'.repeat(100))).toHaveLength(63);
  });

  test('a create whose answer was lost finds its sandbox on the next attempt', async () => {
    const provider = providerWith();
    provider.api.respondOnce('sandboxCreate', 502, {}, { afterwards: true });
    const lost = await provider.create(REQUEST);
    expect(lost.isErr() && lost.error.kind).toBe('unavailable');
    const again = expectOk(await provider.create(REQUEST));
    expect([...provider.api.sandboxes.keys()]).toEqual([again.sandboxId]);
  });

  test('a refused create with no earlier sandbox reports the refusal', async () => {
    const provider = providerWith();
    provider.api.respondOnce('sandboxCreate', 200, {
      errors: [{ message: 'memoryGB exceeds your plan maximum' }],
    });
    const result = await provider.create(REQUEST);
    expect(result.isErr() && result.error.message).toContain('exceeds your plan maximum');
  });
});

describe('railway stop and resume', () => {
  test('a requested stop is stopped while Railway still reports RUNNING, for any client', async () => {
    const { provider, handle, sandbox } = await withSandbox();
    expectOk(await provider.stop(handle));
    expect(sandbox.status).toBe('RUNNING');
    expect(sandbox.sessions.at(-1)!.body.command).toContain('funny-runner-control stop');
    // The server builds a provider per operation: nothing may live in memory only.
    expect(expectOk(await provider.connect().status(handle))).toEqual({
      state: 'stopped',
      providerState: 'RUNNING',
    });
  });

  test('a stop still under way is stopping, and a failed one leaves it running', async () => {
    const { provider, handle, sandbox } = await withSandbox();
    expectOk(await provider.stop(handle));
    sandbox.sessions.at(-1)!.running = true;
    expect(expectOk(await provider.status(handle)).state).toBe('stopping');

    provider.api.nextCommand({ exitCode: 5 });
    expect((await provider.stop(handle)).isErr()).toBe(true);
    expect(expectOk(await provider.status(handle)).state).toBe('running');
  });

  test('stopping or asking about a sleeping sandbox never wakes it', async () => {
    const { provider, handle, sandbox } = await withSandbox();
    sandbox.status = 'SLEEPING';
    expectOk(await provider.stop(handle));
    expect(expectOk(await provider.status(handle)).state).toBe('stopped');
    expect(sandbox.status).toBe('SLEEPING');
    expect(provider.api.requests.some((r) => r.path === '/http/exec')).toBe(false);
  });

  test('resume wakes a sleeping sandbox and starts its runner', async () => {
    const { provider, handle, sandbox } = await withSandbox();
    expectOk(await provider.stop(handle));
    sandbox.status = 'SLEEPING';
    expectOk(await provider.resume(handle));
    expect(sandbox.sessions.at(-2)!.body.command).toContain('funny-runner-control start');
    expect(sandbox.sessions.at(-1)!.name).toStartWith('funny-awake-');
    expect(expectOk(await provider.status(handle)).state).toBe('running');
  });

  test('a command stays open while the runner runs, and does not hide a stop', async () => {
    const { provider, handle, sandbox } = await withSandbox();
    expectOk(await provider.keepAwake!(handle));
    const awake = sandbox.sessions.at(-1)!;
    // Not waited for: it ends with the runner, days later perhaps.
    expect(awake.body).toMatchObject({ timeoutSec: 604_800 });
    expect(awake.body.wait).toBeUndefined();
    expect(awake.running).toBe(true);
    expectOk(await provider.stop(handle));
    expect(expectOk(await provider.status(handle)).state).toBe('stopped');
  });

  test('resume of a destroyed sandbox is not-found', async () => {
    const { provider, handle, sandbox } = await withSandbox();
    sandbox.status = 'DESTROYED';
    const result = await provider.resume(handle);
    expect(result.isErr() && result.error.kind).toBe('not-found');
  });
});

describe('railway commands', () => {
  test('a command longer than one wait is awaited under the same session', async () => {
    const { provider, handle, sandbox } = await withSandbox();
    provider.api.nextCommand({ waits: 3 });
    const result = expectOk(await provider.exec(handle, 'sleep 200', { timeoutMs: 300_000 }));
    expect(result).toEqual({ exitCode: 0, stdout: 'ok', stderr: '' });
    const sent = provider.api.requests.filter((r) => r.path === '/http/exec');
    expect(sent).toHaveLength(4);
    expect(new Set(sent.map((r) => r.body.sessionName)).size).toBe(1);
    expect(sent[0].body).toMatchObject({ wait: true, timeoutSec: 300 });
    expect(sandbox.sessions).toHaveLength(1);
  });

  test('a lost answer does not run the command twice', async () => {
    const { provider, handle, sandbox } = await withSandbox();
    provider.api.respondOnce('/http/exec', 502, { error: 'sandbox_error' }, { afterwards: true });
    expectOk(await provider.exec(handle, 'make thing'));
    expect(sandbox.sessions).toHaveLength(1);
  });

  test('the project token never reaches the command gateway', async () => {
    const { provider, handle } = await withSandbox();
    expectOk(await provider.exec(handle, 'true'));
    const sent = provider.api.requests.find((r) => r.path === '/http/exec')!;
    expect(JSON.stringify(sent)).not.toContain(VALID_TOKEN);
  });

  test("the runner's credentials travel over stdin, not in a command", async () => {
    const { provider, handle, sandbox } = await withSandbox();
    expectOk(await provider.writeFile!(handle, "/root/it's.env", 'RUNNER_PROVISION_TOKEN=secret'));
    const [write] = sandbox.sessions;
    expect(write.stdin).toBe('RUNNER_PROVISION_TOKEN=secret');
    expect(write.body.command).toBe(`umask 077 && cat > '/root/it'\\''s.env'`);

    // The start command reads $HOME first; the fake prints `ok`, which is refused.
    const start = await linuxStartCommand(provider, handle, 'RUNNER_PROVISION_TOKEN=secret');
    expect(start.isErr()).toBe(true);
    expect(sandbox.sessions.map((s) => s.body.command).join('\n')).not.toContain('secret');
  });

  test('a failed file write is an error', async () => {
    const { provider, handle } = await withSandbox();
    provider.api.nextCommand({ exitCode: 1 });
    expect((await provider.writeFile!(handle, '/nope/x', 'x')).isErr()).toBe(true);
  });
});

describe('railway templates', () => {
  const build = { serverVersion: 'abc123', installScript: 'echo install', scriptEnv: {} };

  test('buildTemplate installs, captures and destroys the throwaway sandbox', async () => {
    const provider = providerWith();
    expect(expectOk(await provider.buildTemplate!(build)).ref).toBe('funny-runner-abc123');
    const [machine] = [...provider.api.sandboxes.values()];
    expect(machine.status).toBe('DESTROYED');
    expect(machine.input.destroyAfterIdleMinutes).toBeGreaterThan(0);
    expect(machine.sessions[0].body.command).toContain('echo install');
    expect(expectOk(await provider.resolveTemplate('abc123')).ref).toBe('funny-runner-abc123');
  });

  test('the desktop template has its own name beside the base one', async () => {
    const provider = providerWith();
    const variantScript = 'echo display';
    expectOk(await provider.buildTemplate!(build));
    const desktop = expectOk(
      await provider.buildTemplate!({ ...build, variant: 'desktop', variantScript }),
    );
    expect(desktop.ref).toBe('funny-runner-desktop-abc123');
    // The display first, as a command of its own.
    const machine = [...provider.api.sandboxes.values()].at(-1)!;
    const commands = machine.sessions.map((session) => session.body.command);
    expect(commands[0]).toContain('echo display');
    expect(commands[1]).toContain('echo install');
    expect(expectOk(await provider.resolveTemplate('abc123', 'desktop')).ref).toBe(desktop.ref);
    expect((await provider.resolveTemplate('abc123')).isOk()).toBe(true);
  });

  test('a checkpoint whose request was cut is awaited, not failed', async () => {
    const provider = providerWith();
    provider.api.respondOnce('sandboxCheckpointCreate', 524, {}, { afterwards: true });
    expect((await provider.buildTemplate!(build)).isOk()).toBe(true);
  });

  test('a checkpoint another server finished during the install is not this build’s', async () => {
    const provider = providerWith();
    provider.api.checkpoints.set('funny-runner-abc123', 'cp_other');
    expect(expectOk(await provider.buildTemplate!(build)).foundReady).toBe(true);
    expect(provider.api.checkpoints.get('funny-runner-abc123')).toBe('cp_other');
  });

  test('a failed install saves nothing and still destroys the sandbox', async () => {
    const provider = providerWith();
    provider.api.nextCommand({ exitCode: 2 });
    const result = await provider.buildTemplate!(build);
    expect(result.isErr() && result.error.kind).toBe('provider');
    expect(provider.api.checkpoints.has('funny-runner-abc123')).toBe(false);
    expect([...provider.api.sandboxes.values()].map((s) => s.status)).toEqual(['DESTROYED']);
  });

  test('deleting a template is idempotent and leaves the other checkpoints', async () => {
    const provider = providerWith();
    provider.api.checkpoints.set('someone-elses', 'cp_other');
    const template = { providerId: 'railway', ref: 'funny-runner-0.0.0-test' };
    expectOk(await provider.deleteTemplate!(template));
    expectOk(await provider.deleteTemplate!(template));
    expect([...provider.api.checkpoints.keys()]).toEqual(['someone-elses']);
  });
});

describe('railway errors', () => {
  test('map onto normalized kinds', async () => {
    const graphql = (message: string) => ({ errors: [{ message }], data: null });
    const cases: Array<[number, any, SandboxError['kind']]> = [
      [200, graphql('Not Authorized'), 'auth'],
      [200, graphql('Too many sandbox checkpoints in environment'), 'quota'],
      [200, graphql('Sandbox not found'), 'not-found'],
      [200, graphql('Something else'), 'provider'],
      [401, { error: 'Authentication required' }, 'auth'],
      [429, {}, 'rate-limited'],
      [503, {}, 'unavailable'],
    ];
    for (const [status, body, kind] of cases) {
      const provider = providerWith();
      provider.api.respondOnce('sandboxCheckpoints', status, body);
      const result = await provider.resolveTemplate('v-next');
      expect([kind, result.isErr() && result.error.kind]).toEqual([kind, kind]);
    }
  });

  test('a machine that is gone is not-found, and one still coming up is worth a retry', async () => {
    const kindFor = async (status: string, what = 'Sandbox') => {
      const { provider, handle } = await withSandbox();
      provider.api.respondOnce('shell-sessions', 403, {
        error: `\r\n${what} is not running (status: ${status}).\r\n`,
      });
      const run = await provider.exec(handle, 'true');
      return run.isErr() ? run.error.kind : 'ok';
    };
    expect(await kindFor('DESTROYED')).toBe('not-found');
    expect(await kindFor('CREATING')).toBe('ok');
    // What a sleeping machine answers to the request that wakes it.
    expect(await kindFor('exited', "Your service's container")).toBe('ok');
  });

  test('a rate limit carries the wait Railway asks for', async () => {
    const provider = providerWith();
    provider.api.respondOnce('projectToken', 429, {}, { headers: { 'retry-after': '7' } });
    const result = await provider.validate();
    expect(result.isErr() && result.error).toMatchObject({
      kind: 'rate-limited',
      retryAfterMs: 7000,
    });
  });
});
