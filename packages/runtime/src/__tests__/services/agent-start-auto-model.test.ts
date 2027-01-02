import { beforeEach, describe, expect, test, vi } from 'bun:test';

import { DEFAULT_MODEL } from '@funny/shared/models';

import { cleanupThreadActor } from '../../services/thread-status-machine.js';
/**
 * The automatic model at agent start: the process always gets a real model,
 * chosen once per turn, and a server that does not answer never stops a start.
 */
import { edges, createStartHarness, resetEdges } from '../helpers/agent-start-harness.js';

const { resolveAutoModel } = await import('../../services/agent-startup/auto-model.js');

const PROMPT = { threadId: 't1', prompt: 'fix the typo' };

describe('resolveAutoModel', () => {
  test('the model the server chose', async () => {
    const fetch = vi.fn(async () => ({ model: 'haiku-5.5' }));
    expect(await resolveAutoModel(PROMPT, fetch)).toBe('haiku-5.5');
    expect(fetch).toHaveBeenCalledWith('t1', 'fix the typo');
  });

  test.each([
    ['an old server', async () => Promise.reject(new Error('operation is not allowed'))],
    ['no model', async () => null],
    ['a model this runner does not know', async () => ({ model: 'opus-99' })],
    ['the sentinel itself', async () => ({ model: 'auto' })],
    ['no answer', () => new Promise<null>(() => {})],
  ])('%s leaves the default model', async (_case, fetch) => {
    expect(await resolveAutoModel(PROMPT, fetch, 20)).toBe(DEFAULT_MODEL);
  });

  test('a long message is sent as its start and its end', async () => {
    const fetch = vi.fn(async (_id: string, _prompt: string) => ({ model: 'sonnet-5.6' }));
    await resolveAutoModel({ threadId: 't1', prompt: `start${'x'.repeat(50_000)}end` }, fetch);
    const sent = fetch.mock.calls[0]?.[1] ?? '';
    expect(sent.length).toBeLessThan(5_000);
    expect(sent.startsWith('start') && sent.endsWith('end')).toBe(true);
  });
});

describe('a start of a thread set to auto', () => {
  beforeEach(() => {
    resetEdges();
    cleanupThreadActor('t1');
    edges.getProject.mockImplementation(async () => ({ id: 'proj-1', path: '/tmp/repo' }));
  });

  const start = (
    { lifecycle }: ReturnType<typeof createStartHarness>,
    model: 'auto' | 'opus-5.6',
    steer = false,
  ) =>
    lifecycle.startAgent(
      't1',
      'fix the typo',
      '/tmp/repo',
      model,
      'autoEdit',
      undefined,
      undefined,
      undefined,
      'claude',
      undefined,
      false,
      undefined,
      steer,
    );
  const spawned = () => edges.spawn.mock.calls.map(([options]) => options.model);

  test('asks at each turn, and a steer keeps the turn’s model', async () => {
    const harness = createStartHarness();
    harness.seedThread({ id: 't1', model: 'auto' });
    edges.routeModel.mockImplementation(async () => ({ model: 'haiku-5.5' }));
    expect((await start(harness, 'auto')).isOk()).toBe(true);
    edges.routeModel.mockImplementation(async () => ({ model: 'sonnet-5.6' }));
    expect((await start(harness, 'auto', true)).isOk()).toBe(true);
    expect((await start(harness, 'auto')).isOk()).toBe(true);
    expect(spawned()).toEqual(['haiku-5.5', 'haiku-5.5', 'sonnet-5.6']);
    expect(edges.routeModel).toHaveBeenCalledTimes(2);
  });

  test('a fixed model asks nothing', async () => {
    const harness = createStartHarness();
    harness.seedThread({ id: 't1' });
    expect((await start(harness, 'opus-5.6')).isOk()).toBe(true);
    expect(spawned()).toEqual(['opus-5.6']);
    expect(edges.routeModel).not.toHaveBeenCalled();
  });
});
