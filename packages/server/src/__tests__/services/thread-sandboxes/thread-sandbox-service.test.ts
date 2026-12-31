import { describe, expect, test } from 'bun:test';

import {
  resolveRunnerBuild,
  createRunnerTemplateManager,
  type SandboxError,
  type SandboxVariantSupport,
} from '@funny/sandbox';
import { createFakeSandboxProvider, type FakeSandboxProvider } from '@funny/sandbox/providers/fake';
import { createMemoryTemplateLedger, expectOk } from '@funny/sandbox/testing';
import { REVERSE_LINK_LOOPBACK_PORT } from '@funny/shared/reverse-link';
import { ACTIVE_SANDBOX_STATES, nextSandboxState } from '@funny/shared/sandbox-machine';
import { okAsync, errAsync, ResultAsync } from 'neverthrow';

import { hashLlmProxyToken } from '../../../services/llm-proxy/llm-proxy-tokens.js';
import {
  reverseLinkSecret,
  type RunnerLink,
} from '../../../services/thread-sandboxes/runner-link.js';
import { createThreadSandboxService } from '../../../services/thread-sandboxes/thread-sandbox-service.js';
import type {
  ThreadSandboxRow,
  ThreadSandboxStore,
} from '../../../services/thread-sandboxes/thread-sandbox-store.js';
import { buildThreadSandboxRow, sandboxStateOf } from '../../helpers/builders-services.js';

const build = expectOk(resolveRunnerBuild({ FUNNY_BUILD_COMMIT: 'c'.repeat(40) }));

function memoryStore(): ThreadSandboxStore & { rows: Map<string, ThreadSandboxRow> } {
  const rows = new Map<string, ThreadSandboxRow>();
  return {
    rows,
    get: (threadId) => okAsync(rows.get(threadId) ?? null),
    // Same rule as the SQL store: only the inactive generation that was read is replaced.
    put: (row, replaces = null) => {
      const stored = rows.get(row.threadId);
      if (
        stored &&
        (stored.generation !== replaces || ACTIVE_SANDBOX_STATES.has(sandboxStateOf(stored.state)))
      ) {
        return okAsync(false);
      }
      rows.set(row.threadId, { ...row });
      return okAsync(true);
    },
    update: (threadId, patch, generation) => {
      const row = rows.get(threadId);
      if (!row || (generation !== undefined && row.generation !== generation)) {
        return okAsync(false);
      }
      rows.set(threadId, { ...row, ...patch });
      return okAsync(true);
    },
    noteUse: () => okAsync(undefined),
    // Same rule as the SQL store: only states that accept the event move.
    transition: (threadId, event, patch = {}, guard = {}) => {
      const row = rows.get(threadId);
      const own = guard.generation === undefined || row?.generation === guard.generation;
      const next = row && own ? nextSandboxState(sandboxStateOf(row.state), event) : null;
      if (!row || !next) {
        return okAsync({ applied: false, current: row ? sandboxStateOf(row.state) : null });
      }
      rows.set(threadId, { ...row, ...patch, state: next });
      return okAsync({ applied: true, state: next });
    },
    remove: (threadId) => {
      rows.delete(threadId);
      return okAsync(undefined);
    },
  };
}

/** The service with a line where a place is always free: record, take the place, start. */
function ungated(deps: Parameters<typeof createThreadSandboxService>[0]) {
  const service = createThreadSandboxService(deps);
  return {
    ...service,
    provision: (input: Parameters<typeof service.enqueue>[0]) =>
      service
        .enqueue(input)
        .andThen(() =>
          deps.store
            .transition(input.threadId, 'START')
            .mapErr((message) => ({ kind: 'storage' as const, message })),
        )
        .andThen(() => service.start(input)),
  };
}

interface Setup {
  checkouts: Array<{ threadId: string; path: string; repoUrl: string; branch?: string }>;
  provider: FakeSandboxProvider;
  store: ReturnType<typeof memoryStore>;
  deps: Parameters<typeof createThreadSandboxService>[0];
  service: ReturnType<typeof ungated>;
  issued: string[];
  /** Revocations and machine destructions, in order. */
  order: string[];
  /** The `sandbox.provision` activities: spec, steps and outcome. */
  activities: Array<{ spec: { kind: string; userId: string }; steps: string[]; outcome?: string }>;
}

function setup(
  opts: {
    templates?: string[];
    /** What the provider declares; absent: the fake's own (`base` and `desktop`). */
    variants?: SandboxVariantSupport[];
    runnerConnects?: boolean;
    checkoutFails?: boolean;
    runnerLink?: RunnerLink;
    /** Files the provider's `writeFile` got, when it has one. */
    files?: Map<string, string>;
  } = {},
): Setup {
  const files = opts.files;
  const order: string[] = [];
  const fake = createFakeSandboxProvider('fake-valid', {
    templates: opts.templates ?? [],
    variants: opts.variants,
    exec: files
      ? (_id: string, command: string) => ({
          exitCode: 0,
          stdout: command === 'printf %s "$HOME"' ? '/home/user' : '',
          stderr: '',
        })
      : undefined,
    writeFile: files
      ? (_id: string, path: string, content: string) => {
          files.set(path, content);
        }
      : undefined,
  });
  const provider: FakeSandboxProvider = {
    ...fake,
    destroy: (handle) => {
      order.push('destroy');
      return fake.destroy(handle);
    },
  };
  const store = memoryStore();
  const issued: string[] = [];
  const checkouts: Setup['checkouts'] = [];
  const activities: Setup['activities'] = [];
  // The runner "connects" once the start command ran in the sandbox.
  const started = () =>
    provider.commands.some((c) =>
      /funny-runner-control restart|-File '.*control\.ps1'/.test(c.command),
    );
  const deps: Setup['deps'] = {
    connections: {
      providerFor: (userId, id) =>
        userId === 'alice' && id === 'conn-1'
          ? okAsync({ connectionId: id, provider })
          : errAsync({ kind: 'not-found' as const, message: id }),
    },
    templates: createRunnerTemplateManager(build, createMemoryTemplateLedger()),
    build,
    runnerLink: opts.runnerLink ?? { kind: 'direct', serverUrl: 'https://funny.example' },
    issueToken: ({ threadId }) => {
      const token = `rprov_${threadId}`;
      issued.push(token);
      return okAsync({ token });
    },
    sandboxRunnerIdForThread: async () =>
      opts.runnerConnects === false ? null : started() ? 'r-box' : null,
    presence: { isAvailable: async (id) => id === 'r-box' },
    requestCheckout: ({ threadId, path, repoUrl, branch }) => {
      checkouts.push({ threadId, path, repoUrl, branch: branch || undefined });
      return opts.checkoutFails ? errAsync('clone failed') : okAsync(undefined);
    },
    store,
    sleep: async () => {},
    pollMs: 1,
    readyTimeoutMs: 1_000,
    connectTimeoutMs: 200,
    revokeRunners: async (threadId) => {
      order.push(`revoke ${threadId}`);
    },
    activities: {
      trackServerActivity: async (spec, run) => {
        const entry: Setup['activities'][number] = { spec, steps: [] };
        activities.push(entry);
        const result = await run({
          id: 'a1',
          step: (label) => entry.steps.push(label),
          effect: () => {},
          succeed: () => {},
          fail: () => {},
          settled: async () => {},
        });
        entry.outcome = result.isOk()
          ? 'succeeded'
          : `failed: ${String((result.error as { message?: string }).message)}`;
        return result;
      },
    },
  };
  const service = ungated(deps);
  return { provider, store, deps, service, issued, checkouts, order, activities };
}

const input = { userId: 'alice', threadId: 't-1', connectionId: 'conn-1' };

describe('thread sandbox provisioning', () => {
  test('with a ready template: create from it, start the runner with a token, end running', async () => {
    const { provider, store, service, issued } = setup({ templates: [build.version] });
    const row = expectOk(await service.provision(input));

    expect(row).toMatchObject({ state: 'running', runnerId: 'r-box', sizeId: 'default' });
    const [sandbox] = [...provider.sandboxes.values()];
    expect(sandbox.request.template?.ref).toBe(`funny-runner-${build.version}`);
    expect(sandbox.request.idempotencyKey).toBe('t-1:0');
    // Within the strictest provider plan (Boat's trial refuses auto-stops over 2 h).
    expect(sandbox.request.lifetimeMs).toBe(2 * 60 * 60_000);
    const commands = provider.commands.map((c) => c.command);
    expect(commands.some((c) => c.includes('funny-install-runner.sh'))).toBe(false);
    expect(commands.at(-1)).toContain(`RUNNER_PROVISION_TOKEN=${issued[0]}`);
    expect(commands.at(-1)).toContain('TEAM_SERVER_URL=https://funny.example');
    // The sandbox gets an LLM proxy token; only its hash is stored.
    const llmToken = commands.at(-1)?.match(/FUNNY_LLM_PROXY_TOKEN=(llmp_[A-Za-z0-9_-]+)/)?.[1];
    expect(llmToken).toBeDefined();
    expect(store.rows.get('t-1')?.llmTokenHash).toBe(hashLlmProxyToken(llmToken!));
    expect(store.rows.get('t-1')?.sandboxId).toBe(
      sandbox ? [...provider.sandboxes.keys()][0] : null,
    );
  });

  test('a provider that suspends idle machines keeps this one awake once its runner is started', async () => {
    const { provider, service } = setup({ templates: [build.version] });
    const startedWhenAsked: boolean[] = [];
    Object.assign(provider, {
      keepAwake: () => {
        startedWhenAsked.push(
          provider.commands.some((c) => c.command.includes('funny-runner-control restart')),
        );
        return okAsync(undefined);
      },
    });
    expectOk(await service.provision(input));
    expect(startedWhenAsked).toEqual([true]);
  });

  test('with a provider that writes files, no command carries the runner tokens', async () => {
    const files = new Map<string, string>();
    const secretKey = Buffer.from('k'.repeat(32));
    const { provider, service, issued } = setup({
      templates: [build.version],
      files,
      runnerLink: { kind: 'reverse', secretKey },
    });
    const row = expectOk(await service.provision(input));

    expect(row.state).toBe('running');
    const envFile = [...files.values()].join('\n');
    const llmToken = envFile.match(/FUNNY_LLM_PROXY_TOKEN=(llmp_[A-Za-z0-9_-]+)/)?.[1];
    const linkSecret = reverseLinkSecret(secretKey, 't-1', 0);
    expect(envFile).toContain(`RUNNER_PROVISION_TOKEN=${issued[0]}`);
    expect(llmToken).toBeDefined();
    expect(envFile).toContain(linkSecret);
    expect(envFile).toContain('FUNNY_SANDBOX_PUBLIC_BACKUP=0');
    const commands = provider.commands.map((c) => c.command).join('\n');
    for (const secret of [issued[0], llmToken!, linkSecret]) {
      expect(commands).not.toContain(secret);
    }
  });

  test('a reverse link points the runner at the relay and gives it its secret', async () => {
    const secretKey = Buffer.from('k'.repeat(32));
    const { provider, store, service } = setup({
      templates: [build.version],
      runnerLink: { kind: 'reverse', secretKey },
    });
    expectOk(await service.provision(input));
    const start = provider.commands.map((c) => c.command).at(-1);
    expect(start).toContain(`TEAM_SERVER_URL=http://127.0.0.1:${REVERSE_LINK_LOOPBACK_PORT}`);
    expect(start).toContain(`FUNNY_REVERSE_LINK_SECRET=${reverseLinkSecret(secretKey, 't-1', 0)}`);
    expect(store.rows.get('t-1')?.runnerLink).toBe('reverse');
  });

  test('without a template: install on the fly and build the template for the next thread', async () => {
    const { provider, service } = setup();
    const row = expectOk(await service.provision(input));
    expect(row.state).toBe('running');
    const [sandbox] = [...provider.sandboxes.values()];
    expect(sandbox.request.template).toBeUndefined();
    expect(provider.commands[0].command).toContain('funny-install-runner.sh');
    // Background build kicked off for the next thread.
    await Bun.sleep(5);
    expect(provider.templateBuilds).toHaveLength(1);
  });

  test('provisioning is a sandbox.provision activity of the owner, a step per phase', async () => {
    const { service, activities } = setup({ templates: [] });
    expectOk(await service.provision(input));
    expect(activities).toHaveLength(1);
    expect(activities[0]!.spec).toMatchObject({ kind: 'sandbox.provision', userId: 'alice' });
    expect(activities[0]!.steps).toEqual([
      'Creating the machine',
      'Installing the runner',
      'Connecting the runner',
      'Checking out the project',
    ]);
    expect(activities[0]!.outcome).toBe('succeeded');
  });

  test('a failed provisioning fails its activity at the step it reached', async () => {
    const { service, activities } = setup({ templates: [build.version], runnerConnects: false });
    await service.provision(input);
    expect(activities[0]!.steps.at(-1)).toBe('Connecting the runner');
    expect(activities[0]!.outcome).toContain('failed');
  });

  test('a runner that never connects fails the thread and destroys the machine', async () => {
    const { provider, store, service } = setup({
      templates: [build.version],
      runnerConnects: false,
    });
    const result = await service.provision(input);
    expect(result.isErr() && result.error.kind).toBe('sandbox');
    expect(store.rows.get('t-1')?.state).toBe('failed');
    expect(store.rows.get('t-1')?.error).toContain('timed out');
    expect(provider.sandboxes.size).toBe(0);
  });

  test('an active sandbox cannot be provisioned twice; a failed one starts a new generation', async () => {
    const { store, service } = setup({ templates: [build.version] });
    expectOk(await service.provision(input));
    const again = await service.provision(input);
    expect(again.isErr() && again.error.kind).toBe('already-provisioned');

    store.rows.set('t-1', { ...store.rows.get('t-1')!, state: 'failed' });
    const retried = expectOk(await service.provision(input));
    expect(retried.generation).toBe(1);
  });

  test('a foreign connection and an unknown size are refused before anything is created', async () => {
    const { provider, service } = setup({ templates: [build.version] });
    const foreign = await service.provision({ ...input, userId: 'mallory' });
    expect(foreign.isErr() && foreign.error.kind).toBe('connection');
    const size = await service.provision({ ...input, sizeId: 'huge' });
    expect(size.isErr() && size.error.kind).toBe('invalid-size');
    expect(provider.sandboxes.size).toBe(0);
  });

  test('without a template: a thread whose machine is refused leaves no build taking its place', async () => {
    const { provider, service } = setup({ templates: [] });
    provider.create = () => errAsync({ kind: 'quota', message: 'sandbox limit reached (1 of 1)' });

    expect((await service.provision(input)).isErr()).toBe(true);
    await Bun.sleep(5);
    expect(provider.templateBuilds).toHaveLength(0);
  });

  test('an android sandbox starts from its own template and tells its runner', async () => {
    const { provider, service } = setup({
      templates: [build.version, `android-${build.version}`],
      variants: [{ id: 'base' }, { id: 'android', minMemoryGb: 8 }],
    });
    const row = expectOk(await service.provision({ ...input, variant: 'android' }));
    expect(row.variant).toBe('android');
    const [sandbox] = [...provider.sandboxes.values()];
    expect(sandbox.request).toMatchObject({
      variant: 'android',
      template: { ref: `funny-runner-android-${build.version}` },
    });
    expect(provider.commands.some((c) => c.command.includes('FUNNY_SANDBOX_VARIANT=android'))).toBe(
      true,
    );
    // A size with too little memory for Android is refused before anything is created.
    const small = await service.provision({
      ...input,
      threadId: 't-2',
      variant: 'android',
      sizeId: 'small',
    });
    expect(small.isErr() && small.error.kind).toBe('invalid-size');
    expect(provider.sandboxes.size).toBe(1);
  });

  test('a desktop sandbox without a template installs its display, then the runner', async () => {
    const { provider, service } = setup();
    expectOk(await service.provision({ ...input, variant: 'desktop' }));
    const at = (text: string) => provider.commands.findIndex((c) => c.command.includes(text));
    expect(at('Xvfb "$DISPLAY"')).toBeGreaterThanOrEqual(0);
    expect(at('Xvfb "$DISPLAY"')).toBeLessThan(at('FUNNY_REPO_URL='));
    expect(at('FUNNY_SANDBOX_VARIANT=desktop')).toBeGreaterThan(at('FUNNY_REPO_URL='));
  });

  test('a windows sandbox is prepared with the Windows commands only', async () => {
    const { provider, service } = setup({ variants: [{ id: 'base' }, { id: 'windows' }] });
    const checkout = { path: '/home/me/app', repoUrl: 'https://github.com/o/r.git' };
    expectOk(await service.provision({ ...input, variant: 'windows', checkout }));
    const commands = provider.commands.map((c) => c.command);
    expect(commands.some((c) => c.includes('sudo '))).toBe(false);
    expect(commands.some((c) => c.includes('FUNNY_SANDBOX_VARIANT=windows'))).toBe(true);
    expect(commands.at(-1)).toContain("mkdir -p 'C:/home/me'");
  });

  test('a variant the provider lacks is refused before anything is created', async () => {
    const { provider, service } = setup({ templates: [build.version] });
    const result = await service.provision({ ...input, variant: 'android' });
    expect(result.isErr() && result.error.kind).toBe('invalid-variant');
    expect(provider.sandboxes.size).toBe(0);
  });

  test('materializes the project at its path on the sandbox runner once it is connected', async () => {
    const { provider, service, checkouts } = setup({ templates: [build.version] });
    const checkout = {
      path: '/data/projects/acme',
      repoUrl: 'https://github.com/acme/app.git',
      branch: 'feature/login',
    };
    const row = expectOk(await service.provision({ ...input, checkout }));
    expect(row.state).toBe('running');
    expect(checkouts).toEqual([{ threadId: 't-1', ...checkout }]);
    const prepare = provider.commands.find((c) => c.command.includes('mkdir -p'));
    expect(prepare?.command).toContain("sudo mkdir -p '/data/projects'");
  });

  test('a failed checkout fails the thread and destroys the machine', async () => {
    const { provider, store, service } = setup({ templates: [build.version], checkoutFails: true });
    const result = await service.provision({
      ...input,
      checkout: { path: '/data/projects/acme', repoUrl: 'https://github.com/acme/app.git' },
    });
    expect(result.isErr() && result.error.kind).toBe('checkout');
    expect(store.rows.get('t-1')?.state).toBe('failed');
    expect(provider.sandboxes.size).toBe(0);
  });

  test('a project path needing shell quoting is refused', async () => {
    const { checkouts, service } = setup({ templates: [build.version] });
    const result = await service.provision({
      ...input,
      checkout: { path: "/data/it's here", repoUrl: 'https://github.com/acme/app.git' },
    });
    expect(result.isErr() && result.error.kind).toBe('checkout');
    expect(checkouts).toHaveLength(0);
  });

  test('stop then resume a disk-preserving sandbox; the runner comes back', async () => {
    const { provider, store, service } = setup({ templates: [build.version] });
    expectOk(await service.provision(input));
    expect(expectOk(await service.stop('t-1'))).toBe('stopped');
    const [sandbox] = [...provider.sandboxes.values()];
    expect(sandbox.state).toBe('stopped');
    expect(store.rows.get('t-1')?.state).toBe('stopped');

    expect(expectOk(await service.resume('t-1'))).toBe('r-box');
    expect(sandbox.state).toBe('running');
    expect(store.rows.get('t-1')?.state).toBe('running');
  });

  test('an expired disk on resume marks the thread lost', async () => {
    const { provider, store, service } = setup({ templates: [build.version] });
    expectOk(await service.provision(input));
    expectOk(await service.stop('t-1'));
    provider.expire([...provider.sandboxes.keys()][0]);
    const result = await service.resume('t-1');
    expect(result.isErr() && result.error.kind).toBe('sandbox');
    expect(store.rows.get('t-1')?.state).toBe('lost');
  });

  test('a machine that vanished while running is noticed as lost, a live one is not', async () => {
    const { provider, store, service } = setup({ templates: [build.version] });
    expectOk(await service.provision(input));
    expect(expectOk(await service.noticeLoss('t-1'))).toBe(false);
    expect(store.rows.get('t-1')?.state).toBe('running');

    await provider.destroy({
      providerId: provider.id,
      sandboxId: [...provider.sandboxes.keys()][0]!,
    });
    expect(expectOk(await service.noticeLoss('t-1'))).toBe(true);
    expect(store.rows.get('t-1')?.state).toBe('lost');
  });

  test('stopping a machine that vanished marks it lost instead of running for ever', async () => {
    const { provider, store, service } = setup({ templates: [build.version] });
    expectOk(await service.provision(input));
    await provider.destroy({
      providerId: provider.id,
      sandboxId: [...provider.sandboxes.keys()][0]!,
    });
    expect(expectOk(await service.stop('t-1'))).toBe('lost');
    expect(store.rows.get('t-1')?.state).toBe('lost');
  });

  test('only a running sandbox can be stopped and only a stopped one resumed', async () => {
    const { service } = setup({ templates: [build.version] });
    expect((await service.stop('t-1')).isErr()).toBe(true);
    expectOk(await service.provision(input));
    expect((await service.resume('t-1')).isErr()).toBe(true);
  });
});

describe('stop and resume edge cases (state machine + Effect)', () => {
  /** A provisioned, running sandbox whose runner connection can be switched off. */
  async function runningSandbox() {
    const provider = createFakeSandboxProvider('fake-valid', { templates: [build.version] });
    const store = memoryStore();
    const runner = { online: true };
    const service = ungated({
      connections: { providerFor: (_u, id) => okAsync({ connectionId: id, provider }) },
      templates: createRunnerTemplateManager(build, createMemoryTemplateLedger()),
      build,
      runnerLink: { kind: 'direct', serverUrl: 'https://funny.example' },
      issueToken: () => okAsync({ token: 'rprov_x' }),
      sandboxRunnerIdForThread: async () => 'r-box',
      presence: { isAvailable: async () => runner.online },
      revokeRunners: async () => {},
      store,
      sleep: async () => {},
      pollMs: 1,
    });
    expectOk(await service.provision(input));
    return { provider, store, service, runner };
  }

  test('a wake cut short puts the sandbox back to sleep with its disk, and the next one works', async () => {
    const { provider, store, service, runner } = await runningSandbox();
    expect(expectOk(await service.stop('t-1'))).toBe('stopped');
    runner.online = false; // the runner never comes back
    const result = await service.resume('t-1', AbortSignal.timeout(50));
    expect(result.isErr()).toBe(true);
    // Never `failed`: the reconciler would destroy the machine and the work on its disk.
    expect(store.rows.get('t-1')?.state).toBe('stopped');
    expect([...provider.sandboxes.values()][0].state).toBe('stopped');
    runner.online = true;
    expect(expectOk(await service.resume('t-1'))).toBe('r-box');
    expect(store.rows.get('t-1')).toMatchObject({ state: 'running', error: null });
  });

  test('a provider that refuses to wake or stop the machine costs no disk either', async () => {
    const { provider, store, service } = await runningSandbox();
    expectOk(await service.stop('t-1'));
    provider.failNext({ kind: 'auth', message: 'refused' });
    expect((await service.resume('t-1')).isErr()).toBe(true);
    expect(store.rows.get('t-1')).toMatchObject({ state: 'stopped', error: 'refused' });

    const stop = provider.stop;
    Object.assign(provider, {
      resume: () => errAsync({ kind: 'auth' as const, message: 'refused' }),
      stop: () => errAsync({ kind: 'provider' as const, message: 'cannot stop' }),
    });
    expect((await service.resume('t-1')).isErr()).toBe(true);
    // Left to the idle sweeper, which stops it once the provider answers.
    expect(store.rows.get('t-1')?.state).toBe('running');
    Object.assign(provider, { stop });
    expect(expectOk(await service.stop('t-1'))).toBe('stopped');
    expect(provider.sandboxes.size).toBe(1);
  });

  test('a stop the provider refuses leaves the sandbox running', async () => {
    const { provider, store, service } = await runningSandbox();
    provider.failNext({ kind: 'provider', message: 'provider down' });
    expect((await service.stop('t-1')).isErr()).toBe(true);
    expect(store.rows.get('t-1')).toMatchObject({ state: 'running', error: 'provider down' });
  });
});

describe('a machine that vanished', () => {
  const gone: SandboxError = { kind: 'not-found', message: 'no such sandbox' };

  test('settles as lost, not running, when a stop finds it gone', async () => {
    const { provider, store, service } = setup({ templates: [build.version] });
    expectOk(await service.provision(input));
    provider.failNext(gone);
    expect(expectOk(await service.stop('t-1'))).toBe('lost');
    expect(store.rows.get('t-1')?.state).toBe('lost');
  });

  test('is found by comparing a running row with its provider', async () => {
    const { provider, store, service } = setup({ templates: [build.version] });
    expectOk(await service.provision(input));
    expect(expectOk(await service.verify('t-1'))).toBe('running');

    // Slept on its own, at the provider's lifetime cap.
    [...provider.sandboxes.values()][0]!.state = 'stopped';
    expect(expectOk(await service.verify('t-1'))).toBe('stopped');
    expectOk(await service.resume('t-1'));

    provider.failNext(gone);
    expect(expectOk(await service.verify('t-1'))).toBe('lost');
    expect(store.rows.get('t-1')?.state).toBe('lost');
  });

  test('a provider that does not answer changes nothing', async () => {
    const { provider, store, service } = setup({ templates: [build.version] });
    expectOk(await service.provision(input));
    provider.failNext({ kind: 'provider', message: 'provider down' });
    expect((await service.verify('t-1')).isErr()).toBe(true);
    expect(store.rows.get('t-1')?.state).toBe('running');
  });
});

describe("destroying a deleted thread's sandbox", () => {
  test('revokes the runners, destroys the machine and drops the row', async () => {
    const { provider, store, service, order } = setup({ templates: [build.version] });
    expectOk(await service.provision(input));
    order.length = 0;
    expectOk(await service.destroy('t-1'));
    expect(provider.sandboxes.size).toBe(0);
    expect(order).toEqual(['revoke t-1', 'destroy']);
    expect(store.rows.has('t-1')).toBe(false);
  });

  test('works on a stopped sandbox and is a no-op without one', async () => {
    const { provider, store, service } = setup({ templates: [build.version] });
    expectOk(await service.destroy('t-1'));
    expectOk(await service.provision(input));
    expectOk(await service.stop('t-1'));
    expectOk(await service.destroy('t-1'));
    expect(provider.sandboxes.size).toBe(0);
    expect(store.rows.has('t-1')).toBe(false);
  });

  test('a machine the provider already lost still counts as destroyed', async () => {
    const { provider, store, service } = setup({ templates: [build.version] });
    expectOk(await service.provision(input));
    provider.failNext({ kind: 'not-found', message: 'gone' });
    expectOk(await service.destroy('t-1'));
    expect(store.rows.has('t-1')).toBe(false);
  });

  test('a provider failure keeps the row as failed so the leak stays visible', async () => {
    const { provider, store, service, order } = setup({ templates: [build.version] });
    expectOk(await service.provision(input));
    order.length = 0;
    provider.failNext({ kind: 'provider', message: 'provider down' });
    expect((await service.destroy('t-1')).isErr()).toBe(true);
    expect(store.rows.get('t-1')?.state).toBe('failed');
    // The machine may live on, but not what it was given.
    expect(order[0]).toBe('revoke t-1');
  });

  test('a removed provider connection does not keep the runner registered', async () => {
    const { store, service, order } = setup({ templates: [build.version] });
    expectOk(await service.provision(input));
    store.rows.set('t-1', { ...store.rows.get('t-1')!, connectionId: 'gone' });
    order.length = 0;
    expect((await service.destroy('t-1')).isErr()).toBe(true);
    expect(order).toEqual(['revoke t-1']);
  });

  test('a failed setup and a new generation each end the access of the runners before them', async () => {
    const { store, service, order } = setup({ templates: [build.version], checkoutFails: true });
    const checkout = { path: '/data/projects/acme', repoUrl: 'https://github.com/acme/app.git' };
    expect((await service.provision({ ...input, checkout })).isErr()).toBe(true);
    expect(order).toEqual(['revoke t-1', 'revoke t-1', 'destroy']);

    // Its machine is gone, so nothing but the revocation tells it apart.
    expect(store.rows.get('t-1')).toMatchObject({ state: 'failed', sandboxId: null });
    order.length = 0;
    expectOk(await service.provision(input));
    expect(order).toEqual(['revoke t-1']);
  });
});

describe('step ordering and cancellation', () => {
  /**
   * A fake whose runner install takes `installMs` of real time and whose
   * runner connects as soon as the start command ran; `onInstall` runs when the
   * install begins.
   */
  function slowInstallSetup(opts: { installMs: number; onInstall?: () => void }) {
    const fake = createFakeSandboxProvider('fake-valid', { templates: [] });
    const provider: FakeSandboxProvider = {
      ...fake,
      exec: (handle, command) => {
        if (!command.includes('funny-install-runner')) return fake.exec(handle, command);
        opts.onInstall?.();
        return ResultAsync.fromSafePromise(
          new Promise((resolve) => setTimeout(resolve, opts.installMs)),
        ).andThen(() => fake.exec(handle, command));
      },
    };
    const store = memoryStore();
    const started = () =>
      fake.commands.some((c) => c.command.includes('funny-runner-control restart'));
    const service = ungated({
      connections: { providerFor: (_u, id) => okAsync({ connectionId: id, provider }) },
      templates: createRunnerTemplateManager(build, createMemoryTemplateLedger()),
      build,
      runnerLink: { kind: 'direct', serverUrl: 'https://funny.example' },
      issueToken: () => okAsync({ token: 'rprov_x' }),
      sandboxRunnerIdForThread: async () => (started() ? 'r-box' : null),
      presence: { isAvailable: async (id) => id === 'r-box' },
      revokeRunners: async () => {},
      store,
      sleep: async () => {},
      pollMs: 1,
      connectTimeoutMs: 150,
    });
    return { fake, store, service };
  }

  test('the connect timeout counts from the runner start, not from machine creation', async () => {
    // Install (300 ms) is longer than the connect timeout (150 ms): the runner
    // connects right after it starts, so the sandbox must come up.
    const { service, store } = slowInstallSetup({ installMs: 300 });
    expect(expectOk(await service.provision(input)).state).toBe('running');
    expect(store.rows.get('t-1')?.state).toBe('running');
  });

  test('deleting the thread mid-setup stops it and destroys the machine it created', async () => {
    const controller = new AbortController();
    const { service, fake } = slowInstallSetup({
      installMs: 50,
      onInstall: () => controller.abort(),
    });
    const result = await service.provision({ ...input, signal: controller.signal });
    expect(result.isErr() && result.error.kind).toBe('cancelled');
    expect(fake.sandboxes.size).toBe(0);
    expect(fake.commands.some((c) => c.command.includes('funny-runner-control restart'))).toBe(
      false,
    );
  });
});

describe('ephemeral providers', () => {
  test('stopping destroys the machine and marks the sandbox lost', async () => {
    const provider = createFakeSandboxProvider('fake-valid', {
      templates: [build.version],
      stopPreservesDisk: false,
    });
    const store = memoryStore();
    const service = ungated({
      connections: { providerFor: (_u, id) => okAsync({ connectionId: id, provider }) },
      templates: createRunnerTemplateManager(build, createMemoryTemplateLedger()),
      build,
      runnerLink: { kind: 'direct', serverUrl: 'https://funny.example' },
      issueToken: () => okAsync({ token: 'rprov_x' }),
      sandboxRunnerIdForThread: async () => 'r-box',
      presence: { isAvailable: async () => true },
      revokeRunners: async () => {},
      store,
      sleep: async () => {},
      pollMs: 1,
    });
    expectOk(await service.provision(input));
    expect(expectOk(await service.stop('t-1'))).toBe('lost');
    expect(provider.sandboxes.size).toBe(0);
  });
});

describe('resilience: transient retries, release, abandon, recover', () => {
  type Flaky = 'create' | 'stop' | 'destroy' | 'exec';

  /** A fake whose calls can be made to fail transiently, with the backoff recorded. */
  function resilientSetup() {
    const fake = createFakeSandboxProvider('fake-valid', { templates: [build.version] });
    const failing: Partial<Record<Flaky, number>> = {};
    const calls: Record<Flaky, number> = { create: 0, stop: 0, destroy: 0, exec: 0 };
    const flaky =
      <A extends unknown[], T>(name: Flaky, call: (...args: A) => ResultAsync<T, SandboxError>) =>
      (...args: A): ResultAsync<T, SandboxError> => {
        calls[name] += 1;
        if ((failing[name] ?? 0) > 0) {
          failing[name]! -= 1;
          return errAsync({ kind: 'unavailable', message: `${name} down`, retryAfterMs: 7 });
        }
        return call(...args);
      };
    const provider: FakeSandboxProvider = {
      ...fake,
      create: flaky('create', fake.create),
      stop: flaky('stop', fake.stop),
      destroy: flaky('destroy', fake.destroy),
      exec: flaky('exec', fake.exec),
    };
    const store = memoryStore();
    const waits: number[] = [];
    const runner = { online: true };
    const endedJobsOf: string[] = [];
    const service = ungated({
      connections: { providerFor: (_u, id) => okAsync({ connectionId: id, provider }) },
      templates: createRunnerTemplateManager(build, createMemoryTemplateLedger()),
      build,
      runnerLink: { kind: 'direct', serverUrl: 'https://funny.example' },
      issueToken: () => okAsync({ token: 'rprov_x' }),
      sandboxRunnerIdForThread: async () => 'r-box',
      presence: { isAvailable: async () => runner.online },
      revokeRunners: async () => {},
      endThreadJobs: async (threadId) => {
        endedJobsOf.push(threadId);
      },
      store,
      sleep: async (ms) => {
        waits.push(ms);
      },
      pollMs: 1,
      connectTimeoutMs: 200,
    });
    return { fake, service, store, failing, calls, waits, runner, endedJobsOf };
  }

  test('a transient provider error is retried, honoring its retryAfterMs', async () => {
    const { service, store, failing, calls, waits } = resilientSetup();
    expectOk(await service.provision(input));
    failing.stop = 2;
    expect(expectOk(await service.stop('t-1'))).toBe('stopped');
    expect(calls.stop).toBe(3);
    expect(waits.filter((ms) => ms === 7)).toHaveLength(2);
    expect(store.rows.get('t-1')?.state).toBe('stopped');
  });

  test('retries are capped: a provider that stays down fails the operation', async () => {
    const { service, store, failing, calls } = resilientSetup();
    expectOk(await service.provision(input));
    failing.stop = 99;
    expect((await service.stop('t-1')).isErr()).toBe(true);
    expect(calls.stop).toBe(4); // first attempt + 3 retries
    expect(store.rows.get('t-1')?.state).toBe('running');
  });

  test('create is retried (its idempotency key yields one machine); exec never is', async () => {
    const first = resilientSetup();
    first.failing.create = 1;
    expectOk(await first.service.provision(input));
    expect(first.calls.create).toBe(2);
    expect(first.fake.sandboxes.size).toBe(1);

    const second = resilientSetup();
    second.failing.exec = 1;
    expect((await second.service.provision(input)).isErr()).toBe(true);
    expect(second.calls.exec).toBe(1);
    // The failed setup destroyed its machine and forgot it.
    expect(second.fake.sandboxes.size).toBe(0);
    expect(second.store.rows.get('t-1')).toMatchObject({ state: 'failed', sandboxId: null });
  });

  test('release frees the machine a failed setup could not destroy', async () => {
    const { fake, service, store, failing, endedJobsOf } = resilientSetup();
    failing.exec = 1;
    failing.destroy = 99; // the setup's own cleanup fails too
    expect((await service.provision(input)).isErr()).toBe(true);
    const sandboxId = store.rows.get('t-1')?.sandboxId;
    expect(sandboxId).toBeTruthy();
    expect(fake.sandboxes.has(sandboxId!)).toBe(true);

    failing.destroy = 0;
    expect(expectOk(await service.release('t-1'))).toBe(true);
    expect(fake.sandboxes.size).toBe(0);
    expect(store.rows.get('t-1')).toMatchObject({ state: 'failed', sandboxId: null });
    // Nobody else may settle the jobs that ran on it.
    expect(endedJobsOf).toEqual(['t-1']);
    expect(expectOk(await service.release('t-1'))).toBe(false);
  });

  test('retire destroys a live machine and leaves the thread replaceable', async () => {
    const { fake, service, store, failing } = resilientSetup();
    expectOk(await service.provision(input));
    failing.destroy = 99;
    expect((await service.retire('t-1')).isErr()).toBe(true);
    // Out of use at once, and still known, so the next try frees it.
    expect(store.rows.get('t-1')).toMatchObject({
      state: 'lost',
      sandboxId: expect.any(String),
    });
    failing.destroy = 0;
    expect(expectOk(await service.retire('t-1'))).toBe(true);
    expect(fake.sandboxes.size).toBe(0);
    expect(store.rows.get('t-1')).toMatchObject({ state: 'lost', sandboxId: null });
    expect(expectOk(await service.retire('t-1'))).toBe(false);
    expect(expectOk(await service.retire('t-none'))).toBe(false);
  });

  test('a live sandbox is never released', async () => {
    const { fake, service } = resilientSetup();
    expectOk(await service.provision(input));
    expect(expectOk(await service.release('t-1'))).toBe(false);
    expect(fake.sandboxes.size).toBe(1);
  });

  test('re-provisioning a failed thread releases the machine the old row still held', async () => {
    const { fake, service, store, failing } = resilientSetup();
    failing.exec = 1;
    failing.destroy = 99;
    expect((await service.provision(input)).isErr()).toBe(true);
    const oldId = store.rows.get('t-1')!.sandboxId!;
    failing.destroy = 0;
    expectOk(await service.provision(input));
    expect(fake.sandboxes.has(oldId)).toBe(false);
    expect(fake.sandboxes.size).toBe(1);
  });

  test('abandon fails an orphaned setup and destroys its machine', async () => {
    const { fake, service, store } = resilientSetup();
    expectOk(await service.provision(input));
    // As a crashed server would leave it: mid-install, machine up.
    store.rows.set('t-1', { ...store.rows.get('t-1')!, state: 'installing', runnerId: null });
    expect(expectOk(await service.abandon('t-1', 'server restarted'))).toBe(true);
    expect(fake.sandboxes.size).toBe(0);
    expect(store.rows.get('t-1')).toMatchObject({
      state: 'failed',
      error: 'server restarted',
      sandboxId: null,
    });
  });

  test('recover puts an orphaned wake back to sleep, keeping its disk', async () => {
    const { fake, service, store, runner } = resilientSetup();
    expectOk(await service.provision(input));
    store.rows.set('t-1', { ...store.rows.get('t-1')!, state: 'connecting' });
    runner.online = false;
    expect(expectOk(await service.recover('t-1'))).toBe('stopped');
    const [machine] = [...fake.sandboxes.values()];
    expect(machine.state).toBe('stopped');
  });

  test('recover completes a wake whose runner is back, and an interrupted stop', async () => {
    const { service, store } = resilientSetup();
    expectOk(await service.provision(input));
    store.rows.set('t-1', { ...store.rows.get('t-1')!, state: 'connecting' });
    expect(expectOk(await service.recover('t-1'))).toBe('running');

    store.rows.set('t-1', { ...store.rows.get('t-1')!, state: 'stopping' });
    expect(expectOk(await service.recover('t-1'))).toBe('stopped');
  });
});

describe('requests that race for one thread (#681)', () => {
  /** The row a newer request left while another attempt was still running. */
  const winner = (over: Partial<ThreadSandboxRow> = {}) =>
    buildThreadSandboxRow({
      threadId: 't-1',
      userId: 'alice',
      state: 'provisioning',
      generation: 1,
      sandboxId: 'winner-box',
      llmTokenHash: 'winner-hash',
      ...over,
    });

  /** `store.get` answers only once `count` callers have read, so all of them saw the same row. */
  function readTogether(store: ReturnType<typeof memoryStore>, count: number) {
    const read = store.get;
    const { promise: allRead, resolve } = Promise.withResolvers<void>();
    let reads = 0;
    store.get = (threadId) =>
      read(threadId).andThen((row) => {
        reads += 1;
        if (reads === count) resolve();
        return ResultAsync.fromSafePromise(allRead.then(() => row));
      });
  }

  test.each([
    ['a failed thread', winner({ state: 'failed', generation: 0, sandboxId: null }), 1],
    ['a thread with no sandbox yet', null, 0],
  ])('two enqueues that both read %s: one is recorded', async (_what, stored, generation) => {
    const { store, service, order } = setup({ templates: [build.version] });
    if (stored) store.rows.set('t-1', stored);
    readTogether(store, 2);
    const results = await Promise.all([
      service.enqueue(input),
      service.enqueue({ ...input, sizeId: 'small' }),
    ]);

    const won = results.filter((result) => result.isOk());
    expect(won).toHaveLength(1);
    const lost = results.flatMap((result) => (result.isErr() ? [result.error.kind] : []));
    expect(lost).toEqual(['already-provisioned']);
    expect(store.rows.get('t-1')).toEqual(expectOk(won[0]!));
    expect(store.rows.get('t-1')).toMatchObject({ state: 'queued', generation });
    // The loser ends nobody's access: the runner it would cut off is the winner's.
    expect(order).toEqual(['revoke t-1']);
  });

  /** Runs a whole attempt that `supersede` replaces right after `at` happened in the provider. */
  async function supersededAttempt(
    at: 'create' | 'exec',
    opts: Parameters<typeof setup>[0] = { templates: [build.version] },
  ) {
    const world = setup(opts);
    const { provider, store, service, order } = world;
    const created: string[] = [];
    const supersede = <T>(result: T): T => {
      order.length = 0;
      store.rows.set('t-1', winner());
      return result;
    };
    const { create, exec } = provider;
    provider.create = (request) =>
      create(request).map((handle) => {
        created.push(handle.sandboxId);
        return at === 'create' ? supersede(handle) : handle;
      });
    if (at === 'exec') provider.exec = (...args) => exec(...args).map(supersede);
    const result = await service.provision(input);
    return { ...world, created, result };
  }

  test('an attempt superseded before it stored its machine destroys that machine', async () => {
    const { provider, store, order, created, result } = await supersededAttempt('create');
    expect(result.isErr() && result.error.kind).toBe('conflict');
    expect(created).toHaveLength(1);
    expect(provider.sandboxes.size).toBe(0);
    expect(store.rows.get('t-1')).toEqual(winner());
    // Its runners are the winner's now.
    expect(order).toEqual(['destroy']);
  });

  test.each([
    ['installing', []],
    ['connecting', [build.version]],
  ])('an attempt superseded while %s changes nothing of the winner', async (_step, templates) => {
    const { provider, store, order, result } = await supersededAttempt('exec', { templates });
    expect(result.isErr() && result.error.kind).toBe('conflict');
    expect(provider.sandboxes.size).toBe(0);
    expect(store.rows.get('t-1')).toEqual(winner());
    expect(order).toEqual(['destroy']);
  });

  test('a superseded attempt the provider refuses does not put the winner back in line', async () => {
    const { provider, store, service } = setup({ templates: [build.version] });
    provider.create = () => {
      store.rows.set('t-1', winner());
      return errAsync({ kind: 'full', message: 'no room' });
    };
    const result = await service.provision(input);
    expect(result.isErr() && result.error.kind).toBe('refused');
    expect(store.rows.get('t-1')).toEqual(winner());
  });

  test('a release that ends after a retry does not forget the new machine', async () => {
    const { provider, store, service } = setup({ templates: [build.version] });
    store.rows.set('t-1', winner({ state: 'failed', generation: 0, sandboxId: 'old-box' }));
    provider.destroy = () => {
      store.rows.set('t-1', winner());
      return okAsync(undefined);
    };
    expect(expectOk(await service.release('t-1'))).toBe(true);
    expect(store.rows.get('t-1')).toEqual(winner());
  });

  test('a request whose earlier runners cannot be revoked fails instead of waiting for ever', async () => {
    const { deps, store } = setup({ templates: [build.version] });
    const service = createThreadSandboxService({
      ...deps,
      revokeRunners: async () => {
        throw new Error('database is locked');
      },
    });
    const result = await service.enqueue(input);
    expect(result.isErr() && result.error.kind).toBe('storage');
    expect(store.rows.get('t-1')?.state).toBe('failed');
  });
});
