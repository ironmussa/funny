import { describe, expect, test } from 'bun:test';

import { err, ok } from 'neverthrow';

import {
  createAgentSpawnThread,
  SPAWN_SANDBOX_MAX_PER_HOUR,
  SPAWN_THREAD_MAX_PER_HOUR,
  resolveSpawnProject,
  spawnThreadAccess,
  type AgentSpawnThreadDeps,
  type SandboxSpawnInput,
  type SpawnParentThread,
  type SpawnThreadRequest,
} from '../../services/agent-spawn-thread.js';
import type { StartThreadInput } from '../../services/runner-thread-launcher.js';
import type { SpawnAsk } from '../../services/spawn-requests/index.js';
import { OWN_LINEAGE } from '../../services/thread-lineage.js';

const OWNER = 'user-1';

const parent: SpawnParentThread = {
  id: 't1',
  userId: OWNER,
  projectId: 'p-funny',
  readOnly: false,
  runtime: 'local',
  source: 'web',
  toolPolicy: 'default',
  permissionMode: null,
  lineage: OWN_LINEAGE,
};

const projects = [
  { id: 'p-funny', name: 'funny' },
  { id: 'p-goliiive', name: 'goliiive' },
];

function request(overrides: Partial<SpawnThreadRequest> = {}): SpawnThreadRequest {
  return {
    runnerId: 'r1',
    runnerOwnerId: OWNER,
    threadId: 't1',
    project: 'goliiive',
    title: 'Endpoint',
    prompt: 'Check the endpoint',
    mode: '',
    model: '',
    ...overrides,
  };
}

function setup(overrides: Partial<AgentSpawnThreadDeps> & { row?: SpawnParentThread | null } = {}) {
  const launched: StartThreadInput[] = [];
  const sandboxes: SandboxSpawnInput[] = [];
  const asked: SpawnAsk[] = [];
  const crew: Array<{ parentThreadId: string; childId: string }> = [];
  const recorded: Array<{ childId: string; parentThreadId: string }> = [];
  const deps: AgentSpawnThreadDeps = {
    loadParent: async () => (overrides.row === undefined ? parent : overrides.row),
    isSteerShared: async () => false,
    sandboxThreadOfRunner: async () => null,
    ownerProjects: async () => projects,
    projectRefusal: async () => null,
    canRunnerAccessProject: async () => true,
    crossProjectSpawnsSince: async () => 0,
    projectDefaults: async () => ({
      name: 'funny',
      provider: 'claude',
      model: 'opus',
      permissionMode: 'confirmEdit',
    }),
    sandboxSpawnsSince: async () => 0,
    requestApproval: async (ask) => {
      asked.push(ask);
      return ok('req-1');
    },
    launchSandbox: async (input) => {
      sandboxes.push(input);
      return ok('box-1');
    },
    now: () => new Date('2026-12-08T12:00:00Z'),
    recordParent: async (childId, parentThreadId) => {
      recorded.push({ childId, parentThreadId });
    },
    threadModels: async () => null,
    noteChild: async (parentThreadId, childId) => {
      crew.push({ parentThreadId, childId });
    },
    launch: async (input) => {
      launched.push(input);
      return ok({ thread: {}, threadId: 'child-1', runnerId: 'r1' });
    },
    ...overrides,
  };
  return { ...createAgentSpawnThread(deps), launched, recorded, sandboxes, asked, crew };
}

describe('spawnThreadAccess', () => {
  const facts = { runnerOwnerId: OWNER, sandboxRunner: false, steerShared: false };

  test('allows the owner’s own thread', () => {
    expect(spawnThreadAccess(parent, facts)).toBeNull();
  });

  test('refuses a runner of another user, as a missing thread', () => {
    expect(spawnThreadAccess(parent, { ...facts, runnerOwnerId: 'user-2' })).toBe(
      'Thread not found.',
    );
    expect(spawnThreadAccess(parent, { ...facts, runnerOwnerId: null })).toBe('Thread not found.');
    expect(spawnThreadAccess(null, facts)).toBe('Thread not found.');
  });

  test('refuses sandbox, read-only and steer-shared threads', () => {
    expect(spawnThreadAccess(parent, { ...facts, sandboxRunner: true })).toContain('sandbox');
    expect(spawnThreadAccess({ ...parent, runtime: 'sandbox' }, facts)).toContain('sandbox');
    expect(spawnThreadAccess({ ...parent, readOnly: true }, facts)).toContain('read-only');
    expect(spawnThreadAccess(parent, { ...facts, steerShared: true })).toContain('steering');
  });

  test('refuses threads started by the factory, an automation or another agent', () => {
    for (const source of ['factory', 'automation', 'agent-spawn']) {
      expect(spawnThreadAccess({ ...parent, source }, facts)).not.toBeNull();
    }
  });
});

describe('the line a thread comes from', () => {
  const facts = { runnerOwnerId: OWNER, sandboxRunner: false, steerShared: false };

  test('a fork or a child of a refused thread is refused like it', () => {
    for (const source of ['factory', 'automation']) {
      const lineage = { ancestorIds: ['t0'], sources: [source], complete: true };
      expect(spawnThreadAccess({ ...parent, source: 'fork', lineage }, facts)).not.toBeNull();
    }
  });

  test('a thread whose origin is gone is refused', () => {
    const lineage = { ancestorIds: [], sources: [], complete: false };
    expect(spawnThreadAccess({ ...parent, source: 'fork', lineage }, facts)).toContain(
      'no longer exists',
    );
  });
});

describe('resolveSpawnProject', () => {
  test('finds by id, then by name ignoring case', () => {
    expect(resolveSpawnProject('p-goliiive', projects)._unsafeUnwrap().id).toBe('p-goliiive');
    expect(resolveSpawnProject(' Goliiive ', projects)._unsafeUnwrap().id).toBe('p-goliiive');
  });

  test('an unknown name lists the owner’s projects', () => {
    const error = resolveSpawnProject('nope', projects)._unsafeUnwrapErr();
    expect(error.kind).toBe('not-found');
    expect(error.message).toContain('"goliiive" (p-goliiive)');
  });

  test('a name shared by several projects asks for the id', () => {
    const twins = [...projects, { id: 'p-other', name: 'GOLIIIVE' }];
    const error = resolveSpawnProject('goliiive', twins)._unsafeUnwrapErr();
    expect(error.kind).toBe('invalid');
    expect(error.message).toContain('p-other');
  });
});

describe('createAgentSpawnThread', () => {
  test('starts the thread for the stored owner, in the named project', async () => {
    const { spawn, launched, recorded } = setup();
    const result = await spawn(request());
    expect(recorded).toEqual([{ childId: 'child-1', parentThreadId: 't1' }]);
    expect(result._unsafeUnwrap()).toEqual({
      threadId: 'child-1',
      projectId: 'p-goliiive',
      projectName: 'goliiive',
      mode: 'local',
    });
    expect(launched).toEqual([
      {
        userId: OWNER,
        body: {
          projectId: 'p-goliiive',
          title: 'Endpoint',
          prompt: 'Check the endpoint',
          mode: 'local',
          model: undefined,
          permissionMode: 'confirmEdit',
          source: 'agent-spawn',
          parentThreadId: 't1',
        },
      },
    ]);
  });

  test('a runner of another user starts nothing', async () => {
    const { spawn, launched } = setup();
    const result = await spawn(request({ runnerOwnerId: 'user-2' }));
    expect(result._unsafeUnwrapErr().kind).toBe('refused');
    expect(launched).toEqual([]);
  });

  test('without steer on the project, nothing starts', async () => {
    const { spawn, launched } = setup({ projectRefusal: async () => 'Project not found' });
    const result = await spawn(request());
    expect(result._unsafeUnwrapErr()).toEqual({ kind: 'refused', message: 'Project not found' });
    expect(launched).toEqual([]);
  });

  describe('a project another runner serves', () => {
    const outside = { canRunnerAccessProject: async () => false };
    const ask: SpawnAsk = {
      threadId: 't1',
      ownerId: OWNER,
      projectId: 'p-goliiive',
      title: 'Endpoint',
      prompt: 'Check the endpoint',
      mode: 'local',
      model: '',
    };

    test('asks the owner and starts nothing', async () => {
      const { spawn, launched, asked } = setup(outside);
      const error = (await spawn(request()))._unsafeUnwrapErr();
      expect(error.kind).toBe('needs-approval');
      expect(error.message).toMatch(/^thread_request: req-1$/m);
      expect(asked).toEqual([ask]);
      expect(launched).toEqual([]);
    });

    test('a sandbox there is asked for too', async () => {
      const { spawn, sandboxes, asked } = setup(outside);
      const error = (await spawn(request({ mode: 'sandbox' })))._unsafeUnwrapErr();
      expect(error.kind).toBe('needs-approval');
      expect(asked).toEqual([{ ...ask, mode: 'sandbox' }]);
      expect(sandboxes).toEqual([]);
    });

    test('what is refused anyway never reaches the owner', async () => {
      const refusals: Parameters<typeof setup>[0][] = [
        { row: { ...parent, source: 'automation' } },
        { isSteerShared: async () => true },
        { sandboxThreadOfRunner: async () => 't1' },
        { projectRefusal: async () => 'Project not found' },
      ];
      for (const refusal of refusals) {
        const { spawn, asked } = setup({ ...outside, ...refusal });
        expect((await spawn(request()))._unsafeUnwrapErr().kind).toBe('refused');
        expect(asked).toEqual([]);
      }
    });

    test('an approved request starts, whatever the asking runner reaches', async () => {
      const { startApproved, launched, recorded, asked } = setup(outside);
      expect((await startApproved(ask))._unsafeUnwrap()).toBe('child-1');
      expect(launched[0]?.userId).toBe(OWNER);
      expect(launched[0]?.body).toMatchObject({ projectId: 'p-goliiive', source: 'agent-spawn' });
      expect(recorded).toEqual([{ childId: 'child-1', parentThreadId: 't1' }]);
      expect(asked).toEqual([]);
    });

    test('an approval checks the thread and the owner’s access again', async () => {
      const changed: Parameters<typeof setup>[0][] = [
        { row: null },
        { row: { ...parent, userId: 'user-2' } },
        { isSteerShared: async () => true },
        { projectRefusal: async () => 'Project not found' },
      ];
      for (const change of changed) {
        const { startApproved, launched } = setup({ ...outside, ...change });
        expect((await startApproved(ask)).isErr()).toBe(true);
        expect(launched).toEqual([]);
      }
    });
  });

  test('refuses an unknown mode and an empty prompt', async () => {
    const { spawn, launched } = setup();
    expect((await spawn(request({ mode: 'remote' })))._unsafeUnwrapErr().kind).toBe('invalid');
    expect((await spawn(request({ prompt: '  ' })))._unsafeUnwrapErr().kind).toBe('invalid');
    expect(launched).toEqual([]);
  });

  // openspec agent-tool-policy: a spawned thread gets its owner's Default
  // policy, whatever the policy of the thread that started it. The launch
  // names no policy and no tool list, so the runner copies the owner's
  // permissions; the parent's policy is not even read here.
  test('names no policy and no tool list for a thread in another project', async () => {
    const { spawn, launched } = setup();
    expect((await spawn(request())).isOk()).toBe(true);
    const body = launched[0]!.body as Record<string, unknown>;
    for (const field of ['toolPolicy', 'toolOverride', 'allowedTools', 'disallowedTools']) {
      expect(body[field]).toBeUndefined();
    }
  });

  // openspec orchestrator-crew-wake, D2: an orchestrator starts several at once.
  test.each([
    ['', 'worktree'],
    ['local', 'local'],
    ['worktree', 'worktree'],
  ] as const)('an orchestrator that names mode "%s" starts a %s thread', async (mode, expected) => {
    const { spawn, launched } = setup({ row: { ...parent, toolPolicy: 'orchestrator' } });
    expect((await spawn(request({ mode })))._unsafeUnwrap().mode).toBe(expected);
    expect(launched[0]?.body).toMatchObject({ mode: expected });
  });

  test('tells the crew of each thread that started, a sandbox too, and of no other', async () => {
    const started = setup();
    await started.spawn(request());
    await started.spawn(request({ mode: 'sandbox' }));
    expect(started.crew).toEqual([
      { parentThreadId: 't1', childId: 'child-1' },
      { parentThreadId: 't1', childId: 'box-1' },
    ]);
    const failed = setup({
      launch: async () => err({ kind: 'runner-unavailable', status: 502, message: 'offline' }),
    });
    await failed.spawn(request());
    expect(failed.crew).toEqual([]);
  });

  test('passes worktree mode and the model through', async () => {
    const { spawn, launched } = setup();
    await spawn(request({ mode: 'worktree', model: 'claude:opus-5.6' }));
    expect(launched[0]?.body).toMatchObject({
      mode: 'worktree',
      provider: 'claude',
      model: 'opus-5.6',
    });
  });

  test('starts on the provider, model and thinking level of the entry; a sandbox takes only Claude', async () => {
    const codex = { provider: 'codex', model: 'gpt-5.6-sol', effort: 'high', note: '' } as const;
    const { spawn, launched, sandboxes } = setup({
      threadModels: async () => [
        codex,
        { provider: 'claude', model: 'opus-5.6', effort: 'max', note: '' },
      ],
    });
    await spawn(request({ model: 'codex:gpt-5.6-sol:high' }));
    expect(launched[0]?.body).toMatchObject({
      provider: 'codex',
      model: 'gpt-5.6-sol',
      effort: 'high',
    });
    const refused = await spawn(request({ mode: 'sandbox', model: 'codex:gpt-5.6-sol:high' }));
    expect(refused._unsafeUnwrapErr().message).toContain('only Claude');
    await spawn(request({ mode: 'sandbox', model: 'claude:opus-5.6:max' }));
    expect(sandboxes.map(({ body }) => [body.model, body.effort])).toEqual([['opus-5.6', 'max']]);
  });

  test('an approved request is refused when the owner has since removed its model', async () => {
    const ask = {
      threadId: 't1',
      ownerId: OWNER,
      projectId: 'p-goliiive',
      title: 'T',
      prompt: 'p',
      mode: 'local' as const,
      model: 'claude:opus-5.6',
    };
    const kept = setup();
    expect((await kept.startApproved(ask)).isOk()).toBe(true);
    expect(kept.launched[0]?.body).toMatchObject({ model: 'opus-5.6' });
    const removed = setup({ threadModels: async () => [] });
    expect((await removed.startApproved(ask)).isErr()).toBe(true);
    expect(removed.launched).toEqual([]);
  });

  test('a model the owner does not offer is refused with the ones they do, in a sandbox too', async () => {
    const { spawn, launched, sandboxes, asked } = setup({
      threadModels: async () => [{ provider: 'claude', model: 'haiku-5.5', note: 'simple tasks' }],
      canRunnerAccessProject: async () => false,
    });
    for (const mode of ['', 'sandbox']) {
      const error = (await spawn(request({ mode, model: 'claude:opus-5.6' })))._unsafeUnwrapErr();
      expect(error.kind).toBe('invalid');
      expect(error.message).toContain('Use one of: claude:haiku-5.5');
    }
    expect([...launched, ...sandboxes, ...asked]).toEqual([]);
    expect((await spawn(request({ model: 'claude:haiku-5.5' })))._unsafeUnwrapErr().kind).toBe(
      'needs-approval',
    );
  });

  test('a runner failure is the agent’s answer', async () => {
    const { spawn } = setup({
      launch: async () => err({ kind: 'runner-unavailable', status: 502, message: 'offline' }),
    });
    expect((await spawn(request()))._unsafeUnwrapErr()).toEqual({
      kind: 'runner',
      message: 'offline',
    });
  });

  test('refuses past the hourly limit, counting from an hour ago', async () => {
    const asked: string[] = [];
    const { spawn, launched } = setup({
      crossProjectSpawnsSince: async (userId, since) => {
        asked.push(`${userId}@${since}`);
        return SPAWN_THREAD_MAX_PER_HOUR;
      },
    });
    const result = await spawn(request());
    expect(result._unsafeUnwrapErr().kind).toBe('refused');
    expect(asked).toEqual([`${OWNER}@2026-12-08T11:00:00.000Z`]);
    expect(launched).toEqual([]);
  });
});

describe('a sandbox thread', () => {
  const sandbox = (overrides: Partial<SpawnThreadRequest> = {}) =>
    request({ mode: 'sandbox', project: '', ...overrides });

  test("starts in the parent's project, for the stored owner, with the project's settings", async () => {
    const { spawn, sandboxes, launched } = setup();
    expect((await spawn(sandbox()))._unsafeUnwrap()).toEqual({
      threadId: 'box-1',
      projectId: 'p-funny',
      projectName: 'funny',
      mode: 'sandbox',
    });
    expect(sandboxes).toEqual([
      {
        userId: OWNER,
        parentThreadId: 't1',
        body: {
          projectId: 'p-funny',
          title: 'Endpoint',
          prompt: 'Check the endpoint',
          provider: 'claude',
          model: 'opus',
          permissionMode: 'confirmEdit',
        },
      },
    ]);
    expect(launched).toEqual([]);
  });

  test("never gets a looser permission mode than its parent's", async () => {
    const defaults = { name: 'funny', provider: 'claude', model: 'opus', permissionMode: null };
    const { spawn, sandboxes, launched } = setup({
      row: { ...parent, permissionMode: 'confirmEdit' },
      projectDefaults: async () => defaults,
    });
    await spawn(sandbox());
    await spawn(request());
    expect(sandboxes[0]?.body.permissionMode).toBe('confirmEdit');
    expect(launched[0]?.body).toMatchObject({ permissionMode: 'confirmEdit' });
  });

  test('starts in another project of the owner', async () => {
    const { spawn, sandboxes } = setup();
    await spawn(sandbox({ project: 'goliiive', model: 'claude:sonnet-5.6' }));
    expect(sandboxes[0]?.body).toMatchObject({ projectId: 'p-goliiive', model: 'sonnet-5.6' });
  });

  test("does not take another provider's model, nor one Claude does not have", async () => {
    const { spawn, sandboxes } = setup({
      projectDefaults: async () => ({
        name: 'funny',
        provider: 'codex',
        model: 'gpt-x',
        permissionMode: null,
      }),
    });
    await spawn(sandbox());
    expect(sandboxes[0]?.body.provider).toBe('claude');
    expect(sandboxes[0]?.body.model).not.toBe('gpt-x');
    expect((await spawn(sandbox({ model: 'gpt-x' })))._unsafeUnwrapErr().kind).toBe('invalid');
    expect(sandboxes).toHaveLength(1);
  });

  test('is refused to the threads that may not act as their owner', async () => {
    const rows: SpawnParentThread[] = [
      { ...parent, runtime: 'sandbox' },
      { ...parent, readOnly: true },
      { ...parent, source: 'factory' },
      { ...parent, source: 'automation' },
      { ...parent, source: 'agent-spawn' },
      { ...parent, userId: 'user-2' },
    ];
    for (const row of rows) {
      const { spawn, sandboxes } = setup({ row });
      expect((await spawn(sandbox()))._unsafeUnwrapErr().kind).toBe('refused');
      expect(sandboxes).toEqual([]);
    }
    const steered = setup({ isSteerShared: async () => true });
    expect((await steered.spawn(sandbox()))._unsafeUnwrapErr().message).toContain('steering');
    expect(steered.sandboxes).toEqual([]);
  });

  test('needs access to the project, and approval from a runner outside its scope', async () => {
    const noRole = setup({ projectRefusal: async () => 'Project not found' });
    expect((await noRole.spawn(sandbox()))._unsafeUnwrapErr().kind).toBe('refused');
    const outOfScope = setup({ canRunnerAccessProject: async () => false });
    expect((await outOfScope.spawn(sandbox()))._unsafeUnwrapErr().kind).toBe('needs-approval');
    expect([...noRole.sandboxes, ...outOfScope.sandboxes]).toEqual([]);
  });

  test('a scratch parent must name the project', async () => {
    const { spawn, sandboxes } = setup({ row: { ...parent, projectId: null } });
    expect((await spawn(sandbox()))._unsafeUnwrapErr().kind).toBe('invalid');
    expect((await spawn(sandbox({ project: 'goliiive' }))).isOk()).toBe(true);
    expect(sandboxes).toHaveLength(1);
  });

  test('a prompt that would be a shell command is refused', async () => {
    const { spawn, sandboxes } = setup();
    expect((await spawn(sandbox({ prompt: '  !rm -rf .' })))._unsafeUnwrapErr().kind).toBe(
      'invalid',
    );
    expect(sandboxes).toEqual([]);
  });

  test('the hourly limit counts the ones being started at the same time', async () => {
    const { spawn, sandboxes } = setup({
      sandboxSpawnsSince: async () => SPAWN_SANDBOX_MAX_PER_HOUR - 2,
    });
    const results = await Promise.all([1, 2, 3, 4].map(() => spawn(sandbox())));
    expect(results.filter((r) => r.isOk())).toHaveLength(2);
    expect(sandboxes).toHaveLength(2);
  });

  test('a failed start gives its place back', async () => {
    let refuse = true;
    const { spawn } = setup({
      sandboxSpawnsSince: async () => SPAWN_SANDBOX_MAX_PER_HOUR - 1,
      launchSandbox: async () => (refuse ? err('No sandbox configured') : ok('box-1')),
    });
    expect((await spawn(sandbox()))._unsafeUnwrapErr()).toEqual({
      kind: 'runner',
      message: 'No sandbox configured',
    });
    refuse = false;
    expect((await spawn(sandbox())).isOk()).toBe(true);
  });
});
