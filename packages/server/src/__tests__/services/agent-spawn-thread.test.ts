import { describe, expect, test } from 'bun:test';

import { err, ok } from 'neverthrow';

import {
  createAgentSpawnThread,
  SPAWN_THREAD_MAX_PER_HOUR,
  resolveSpawnProject,
  spawnThreadAccess,
  type AgentSpawnThreadDeps,
  type SpawnParentThread,
  type SpawnThreadRequest,
} from '../../services/agent-spawn-thread.js';
import type { StartThreadInput } from '../../services/runner-thread-launcher.js';
import { OWN_LINEAGE } from '../../services/thread-lineage.js';

const OWNER = 'user-1';

const parent: SpawnParentThread = {
  id: 't1',
  userId: OWNER,
  projectId: 'p-funny',
  readOnly: false,
  runtime: 'local',
  source: 'web',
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
  const recorded: Array<{ childId: string; parentThreadId: string }> = [];
  const deps: AgentSpawnThreadDeps = {
    loadParent: async () => (overrides.row === undefined ? parent : overrides.row),
    isSteerShared: async () => false,
    sandboxThreadOfRunner: async () => null,
    ownerProjects: async () => projects,
    projectRefusal: async () => null,
    canRunnerAccessProject: async () => true,
    crossProjectSpawnsSince: async () => 0,
    now: () => new Date('2026-12-08T12:00:00Z'),
    recordParent: async (childId, parentThreadId) => {
      recorded.push({ childId, parentThreadId });
    },
    launch: async (input) => {
      launched.push(input);
      return ok({ thread: {}, threadId: 'child-1', runnerId: 'r1' });
    },
    ...overrides,
  };
  return { spawn: createAgentSpawnThread(deps), launched, recorded };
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

  test('a runner outside the project’s scope starts nothing', async () => {
    const { spawn, launched } = setup({ canRunnerAccessProject: async () => false });
    const result = await spawn(request());
    expect(result._unsafeUnwrapErr().message).toContain('another of your runners');
    expect(launched).toEqual([]);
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

  test('passes worktree mode and the model through', async () => {
    const { spawn, launched } = setup();
    await spawn(request({ mode: 'worktree', model: 'opus' }));
    expect(launched[0]?.body).toMatchObject({ mode: 'worktree', model: 'opus' });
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
