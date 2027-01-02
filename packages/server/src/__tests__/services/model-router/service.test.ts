import { expect, test, vi } from 'bun:test';

import { DEFAULT_MODEL } from '@funny/shared/models';
import { err, ok } from 'neverthrow';

import type { RouterEngine } from '../../../services/model-router/engine.js';
import type { Tier } from '../../../services/model-router/policy.js';
import type { EngineVerdict } from '../../../services/model-router/protocol.js';
import { chooseModel, type ModelRouterDeps } from '../../../services/model-router/service.js';

function setup(previous: Tier | undefined, verdict?: EngineVerdict) {
  const route = vi.fn<RouterEngine['route']>(async () => (verdict ? ok(verdict) : err('timeout')));
  const deps: ModelRouterDeps = {
    engine: () => ({ route, stop: () => {} }),
    previousTier: async () => previous,
    recentToolCalls: async () => [
      { id: 'c1', name: 'Bash', input: '{"command":"bun test"}', output: 'Exit code 1\nfail' },
    ],
  };
  return { deps, route };
}

test('the engine gets the prompt, what the agent did and whether the thread is on top', async () => {
  const { deps, route } = setup('frontier', { tier: 'capable', difficulty: 0 });
  expect(await chooseModel(deps, 't1', 'arregla el login')).toBe(DEFAULT_MODEL);
  const [question] = route.mock.calls[0] ?? [];
  expect(question?.pinned).toBe(true);
  expect(question?.messages.map((message) => message.role)).toEqual(['assistant', 'tool', 'user']);
  expect(question?.messages[1]?.content[0]).toMatchObject({ is_error: true });
});

test('a stuck thread moves up', async () => {
  const { deps } = setup('mid', { tier: 'capable', difficulty: 0.01 });
  expect(await chooseModel(deps, 't1', 'sigue fallando el test')).toBe(DEFAULT_MODEL);
});

test('a reply that only says to go on keeps the model and asks nothing', async () => {
  const { deps, route } = setup('light', { tier: 'capable', difficulty: 1 });
  expect(await chooseModel(deps, 't1', 'sí, hazlo')).toBe('haiku-5.5');
  expect(route).not.toHaveBeenCalled();
});

test('without an answer a new thread gets the default model and an old one keeps its own', async () => {
  expect(await chooseModel(setup(undefined).deps, 't1', 'arregla el login')).toBe(DEFAULT_MODEL);
  expect(await chooseModel(setup('mid').deps, 't1', 'arregla el login')).toBe('sonnet-5.6');
  const notInstalled = { ...setup(undefined).deps, engine: () => null };
  expect(await chooseModel(notInstalled, 't1', 'arregla el login')).toBe(DEFAULT_MODEL);
});
