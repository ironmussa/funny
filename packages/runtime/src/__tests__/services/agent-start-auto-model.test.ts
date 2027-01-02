/**
 * The automatic model at agent start: the process always gets a real provider
 * and model, chosen once per turn, and a server that does not answer never
 * stops a start.
 */
import { beforeEach, describe, expect, test, vi } from 'bun:test';

import type { PermissionMode } from '@funny/shared';
import { AUTO_MODEL, DEFAULT_MODEL } from '@funny/shared/models';

import type {
  AutoModelRequest,
  ModelRouteRequest,
} from '../../services/agent-startup/auto-model.js';
import type { RuntimeThreadRecord } from '../../services/server-interfaces.js';
import { cleanupThreadActor } from '../../services/thread-status-machine.js';
import { createStartHarness, edges, resetEdges } from '../helpers/agent-start-harness.js';

const { resolveAutoModel } = await import('../../services/agent-startup/auto-model.js');
const { runnableProviders } = await import('../../services/agent-startup/runnable-providers.js');

const HAIKU = { provider: 'claude', model: 'haiku-5.5' } as const;
const SOL = { provider: 'codex', model: 'gpt-5.6-sol' } as const;

describe('resolveAutoModel', () => {
  const REQUEST = { threadId: 't1', prompt: 'fix the typo', permissionMode: 'autoEdit' } as const;
  const runnable = async () => ({
    providers: ['claude', 'codex'],
    unavailableModels: ['sonnet-5.6'],
  });

  test('the provider and model the server chose, from those that can run', async () => {
    const fetchRoute = vi.fn(async () => SOL);
    expect(await resolveAutoModel(REQUEST, undefined, { fetchRoute, runnable })).toEqual(SOL);
    expect(fetchRoute).toHaveBeenCalledWith({
      threadId: 't1',
      prompt: 'fix the typo',
      providers: ['claude', 'codex'],
      unavailableModels: ['sonnet-5.6'],
      sameTurn: false,
    });
  });

  test('what the judge said goes with the question, from a message that says something', async () => {
    const verdict = {
      level: 'mid',
      model: 'claude:haiku-5.5',
      version: 'rubric-1',
      durationMs: 900,
    } as const;
    const judge = vi.fn(async () => verdict);
    const fetchRoute = vi.fn(async (_request: ModelRouteRequest) => HAIKU);
    const ask = async (change: Partial<AutoModelRequest>, onTop = false) => {
      await resolveAutoModel({ ...REQUEST, ...change }, undefined, {
        fetchRoute,
        runnable,
        judge,
        onTop,
      });
      return fetchRoute.mock.lastCall?.[0].verdict;
    };
    expect(await ask({})).toEqual(verdict);
    expect(await ask({ prompt: 'sí, hazlo' })).toBeUndefined();
    expect(await ask({ steer: true })).toBeUndefined();
    expect(await ask({}, true)).toBeUndefined();
    expect(judge).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['an old server', async () => Promise.reject(new Error('operation is not allowed'))],
    ['no model', async () => null],
    ['a model this runner does not know', async () => ({ provider: 'claude', model: 'opus-99' })],
    ['a provider that cannot run it', async () => ({ provider: 'pi', model: 'default' })],
    ['a model its Claude Code lacks', async () => ({ provider: 'claude', model: 'sonnet-5.6' })],
    ['the sentinel itself', async () => ({ provider: 'claude', model: AUTO_MODEL })],
    ['no answer', () => new Promise<null>(() => {})],
  ])('%s leaves the default model', async (_case, fetchRoute) => {
    expect(
      await resolveAutoModel(REQUEST, undefined, { fetchRoute, runnable, timeoutMs: 20 }),
    ).toEqual({ provider: 'claude', model: DEFAULT_MODEL });
  });

  const unanswered = async () => null;
  const offering = (providers: string[], unavailableModels: string[] = []) => ({
    fetchRoute: unanswered,
    runnable: async () => ({ providers, unavailableModels }),
  });
  const onCodex = () => createStartHarness().seedThread({ id: 't1', provider: 'codex' });

  test('the default model never leaves the providers that hold the thread’s limits', async () => {
    // Regression: it went back to the thread's Codex, which cannot confirm each edit.
    expect(await resolveAutoModel(REQUEST, onCodex(), offering(['claude']))).toEqual({
      provider: 'claude',
      model: DEFAULT_MODEL,
    });
    await expect(resolveAutoModel(REQUEST, onCodex(), offering([]))).rejects.toThrow(
      'no installed provider',
    );
  });

  test('the default model is one the installed Claude Code has', async () => {
    const { provider, model } = await resolveAutoModel(
      REQUEST,
      undefined,
      offering(['claude'], [DEFAULT_MODEL, 'opus-5']),
    );
    expect({ provider, model }).toEqual({ provider: 'claude', model: 'opus' });
  });

  test('a command of the thread’s provider stays on it', async () => {
    const fetchRoute = vi.fn(async (_request: ModelRouteRequest) => HAIKU);
    const sentFor = async (prompt: string) => {
      await resolveAutoModel({ ...REQUEST, prompt }, undefined, { fetchRoute, runnable });
      return fetchRoute.mock.lastCall?.[0].providers;
    };
    expect(await sentFor('/security-review now')).toEqual(['claude']);
    expect(await sentFor('/home/me/notes.md says what to do')).toEqual(['claude', 'codex']);
  });

  test('a command of a session whose provider cannot hold the limits is refused', async () => {
    // Regression: `/compact` of a Codex session went to Claude and dropped the session.
    const compact = { ...REQUEST, prompt: '/compact' };
    const thread = { ...onCodex(), sessionId: 'codex-session' };
    await expect(resolveAutoModel(compact, thread, offering(['claude']))).rejects.toThrow(
      'belongs to codex',
    );
    // Without a session there is nothing to lose.
    expect(await resolveAutoModel(compact, onCodex(), offering(['claude']))).toMatchObject({
      provider: 'claude',
    });
  });

  test('a long message is sent as its start and its end', async () => {
    const fetchRoute = vi.fn(async (_request: ModelRouteRequest) => HAIKU);
    const prompt = `start${'x'.repeat(50_000)}end`;
    await resolveAutoModel({ ...REQUEST, prompt }, undefined, { fetchRoute, runnable });
    const sent = fetchRoute.mock.calls[0]?.[0].prompt ?? '';
    expect(sent.length).toBeLessThan(5_000);
    expect(sent.startsWith('start') && sent.endsWith('end')).toBe(true);
  });
});

describe('runnableProviders', () => {
  const installed = async () => ({
    providers: ['claude', 'codex', 'pi', 'cursor'],
    unavailableModels: [],
  });
  const thread = (fields: Partial<RuntimeThreadRecord> = {}) => {
    const harness = createStartHarness();
    return harness.seedThread({ id: 't1', ...fields });
  };
  const providersOf = async (
    permissionMode: PermissionMode,
    fields: Partial<RuntimeThreadRecord> = {},
    override: { disallowedTools?: string[] } = {},
  ) =>
    (await runnableProviders({ thread: thread(fields), permissionMode, override }, installed))
      .providers;

  beforeEach(resetEdges);

  test.each<[PermissionMode, string[]]>([
    ['autoEdit', ['claude', 'codex', 'pi', 'cursor']],
    ['plan', ['claude', 'codex']],
    ['confirmEdit', ['claude', 'pi']],
    ['ask', ['claude', 'pi']],
    ['auto', ['claude']],
  ])('%s runs only where it is held', async (mode, expected) => {
    expect(await providersOf(mode)).toEqual(expected);
  });

  test('a denied tool, a read-only thread and a policy leave out who ignores them', async () => {
    expect(await providersOf('autoEdit', {}, { disallowedTools: ['Bash'] })).toEqual([
      'claude',
      'pi',
    ]);
    expect(await providersOf('autoEdit', { readOnly: true })).toEqual(['claude', 'codex']);
    const toolPolicy = JSON.stringify({
      id: 'orchestrator',
      allowedTools: [],
      disallowedTools: [],
    });
    expect(await providersOf('autoEdit', { toolPolicy })).toEqual(['claude']);
  });
});

describe('a start of a thread set to the automatic model', () => {
  beforeEach(() => {
    resetEdges();
    cleanupThreadActor('t1');
    edges.getProject.mockImplementation(async () => ({ id: 'proj-1', path: '/tmp/repo' }));
  });

  type Harness = ReturnType<typeof createStartHarness>;
  const start = async (
    { lifecycle }: Harness,
    {
      model = AUTO_MODEL,
      steer = false,
      permissionMode = 'autoEdit',
    }: {
      model?: 'opus-5.6' | typeof AUTO_MODEL;
      steer?: boolean;
      permissionMode?: PermissionMode;
    } = {},
  ) => {
    const started = await lifecycle.startAgent(
      't1',
      'fix the typo',
      '/tmp/repo',
      model,
      permissionMode,
      undefined,
      undefined,
      undefined,
      'claude',
      undefined,
      false,
      'max',
      steer,
    );
    expect(started.isOk()).toBe(true);
  };
  const spawned = () =>
    edges.spawn.mock.calls.map(([{ provider, model }]) => ({ provider, model }));
  const choose = (choice: (typeof HAIKU | typeof SOL) & { level?: string }) =>
    edges.routeModel.mockImplementation(async () => choice);

  test('asks at each turn, and a steer keeps the turn’s model', async () => {
    const harness = createStartHarness();
    harness.seedThread({ id: 't1', model: AUTO_MODEL });
    choose(HAIKU);
    await start(harness);
    choose(SOL);
    await start(harness, { steer: true });
    await start(harness);
    expect(spawned()).toEqual([HAIKU, HAIKU, SOL]);
    expect(edges.routeModel).toHaveBeenCalledTimes(2);
  });

  test('a thread on the strongest level is not judged until its user picks another model', async () => {
    const harness = createStartHarness();
    harness.seedThread({ id: 't1', model: AUTO_MODEL });
    choose({ ...SOL, level: 'frontier' });
    await start(harness);
    await start(harness);
    expect(edges.judgeMessage).toHaveBeenCalledTimes(1);
    await start(harness, { model: 'opus-5.6' });
    await start(harness);
    expect(edges.judgeMessage).toHaveBeenCalledTimes(2);
    expect(spawned()[0]).toEqual(SOL);
  });

  test('a steer that asks to confirm each edit leaves a provider that cannot', async () => {
    const harness = createStartHarness();
    harness.seedThread({ id: 't1', model: AUTO_MODEL });
    choose(SOL);
    await start(harness);
    // The server repeats its choice: the runner refuses it too.
    await start(harness, { steer: true, permissionMode: 'confirmEdit' });
    expect(spawned()).toEqual([SOL, { provider: 'claude', model: DEFAULT_MODEL }]);
  });

  test('a steer back to the automatic model keeps the fixed one of the turn', async () => {
    const harness = createStartHarness();
    harness.seedThread({ id: 't1', model: AUTO_MODEL });
    choose(SOL);
    await start(harness);
    await start(harness, { model: 'opus-5.6' });
    await start(harness, { steer: true });
    expect(spawned().at(-1)).toEqual({ provider: 'claude', model: 'opus-5.6' });
  });

  test('another provider starts a new session and gets the history', async () => {
    const harness = createStartHarness();
    harness.seedThread({
      id: 't1',
      model: AUTO_MODEL,
      provider: 'claude',
      sessionId: 'claude-session',
    });
    choose(SOL);
    await start(harness);
    expect(edges.spawn.mock.calls[0]?.[0].sessionId).toBeUndefined();
    expect(harness.threads.get('t1')).toMatchObject({
      provider: 'codex',
      sessionId: null,
      contextRecoveryReason: 'provider_changed',
    });
  });

  test('the same provider goes on with its session', async () => {
    const harness = createStartHarness();
    harness.seedThread({
      id: 't1',
      model: AUTO_MODEL,
      provider: 'claude',
      sessionId: 'claude-session',
    });
    choose(HAIKU);
    await start(harness);
    expect(edges.spawn.mock.calls[0]?.[0].sessionId).toBe('claude-session');
  });

  test('a request that names an older provider does not move the thread to it', async () => {
    const harness = createStartHarness();
    harness.seedThread({ id: 't1', model: AUTO_MODEL, provider: 'codex' });
    await start(harness);
    expect(harness.threads.get('t1')?.provider).toBe('codex');
    expect(spawned()[0]?.provider).toBe('codex');
  });

  test('a fixed model asks nothing', async () => {
    const harness = createStartHarness();
    harness.seedThread({ id: 't1' });
    await start(harness, { model: 'opus-5.6' });
    expect(spawned()).toEqual([{ provider: 'claude', model: 'opus-5.6' }]);
    expect(edges.routeModel).not.toHaveBeenCalled();
  });
});
