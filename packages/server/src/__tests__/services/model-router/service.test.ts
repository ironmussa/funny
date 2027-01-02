import { expect, test, vi } from 'bun:test';

import { resolveAutoModelLevels, type AutoModelLevel } from '@funny/shared/contracts/auto-model';
import type { JudgeVerdict } from '@funny/shared/contracts/auto-model-judge';
import { DEFAULT_MODEL } from '@funny/shared/models';
import { err, ok } from 'neverthrow';

import type { RouterEngine } from '../../../services/model-router/engine.js';
import { CLASSIFIER_VERSION } from '../../../services/model-router/policy.js';
import type { EngineVerdict } from '../../../services/model-router/protocol.js';
import { routeTurn, type ModelRouterDeps } from '../../../services/model-router/service.js';

const MID = { provider: 'codex', model: 'gpt-5.6-sol' };
const LEVELS = resolveAutoModelLevels({ mid: MID });
const LIGHT = { provider: 'claude', model: 'haiku-5.5' };
const FRONTIER = { provider: 'claude', model: DEFAULT_MODEL };

function setup(previous: AutoModelLevel | undefined, verdict?: EngineVerdict) {
  const route = vi.fn<RouterEngine['route']>(async () => (verdict ? ok(verdict) : err('timeout')));
  const startTurn = vi.fn<ModelRouterDeps['startTurn']>(async () => {});
  const deps: ModelRouterDeps = {
    engine: () => ({ route, stop: () => {} }),
    thread: async () => ({ userId: 'u1', provider: 'claude', cost: 1.5 }),
    levels: async () => LEVELS,
    previousLevel: async () => previous,
    lastTurn: async () => undefined,
    recentToolCalls: async () => [
      { id: 'c1', name: 'Bash', input: '{"command":"bun test"}', output: 'Exit code 1\nfail' },
    ],
    recordModel: async () => 'm1',
    startTurn,
  };
  return { deps, route, startTurn };
}

const saying = (level: AutoModelLevel): JudgeVerdict => ({
  level,
  model: 'claude:haiku-5.5',
  version: 'rubric-1',
  durationMs: 900,
});

const request = (prompt: string, sameTurn = false) => ({
  threadId: 't1',
  prompt,
  providers: ['claude', 'codex'],
  unavailableModels: [],
  sameTurn,
});

test('the engine gets the prompt and what the agent did', async () => {
  const { deps, route } = setup('mid', { tier: 'capable', difficulty: 0 });
  expect(await routeTurn(deps, request('arregla el login'))).toMatchObject(FRONTIER);
  const [question] = route.mock.calls[0] ?? [];
  expect(question?.messages.map((message) => message.role)).toEqual(['assistant', 'tool', 'user']);
  expect(question?.messages[1]?.content[0]).toMatchObject({ is_error: true });
});

test('an ordinary task runs on the provider set for its level, and the turn is recorded', async () => {
  const { deps, startTurn } = setup(undefined, { tier: 'efficient', difficulty: 0.2 });
  expect(await routeTurn(deps, request('arregla el login'))).toEqual({
    ...MID,
    messageId: 'm1',
    level: 'mid',
  });
  expect(startTurn).toHaveBeenCalledWith({
    threadId: 't1',
    messageId: 'm1',
    userId: 'u1',
    ...MID,
    level: 'mid',
    reason: 'judged',
    judgeModel: 'local-classifier',
    judgeVersion: CLASSIFIER_VERSION,
    judgeLevel: 'mid',
    judgeMs: expect.any(Number),
    difficulty: 0.2,
    previousLevel: undefined,
    costBefore: 1.5,
  });
});

test('what the runner’s judge said decides, and the engine is not asked', async () => {
  const { deps, route, startTurn } = setup('light', { tier: 'efficient', difficulty: 0 });
  const hard = { ...request('a veces se cobra dos veces'), verdict: saying('frontier') };
  expect(await routeTurn(deps, hard)).toEqual({ ...FRONTIER, messageId: 'm1', level: 'frontier' });
  expect(route).not.toHaveBeenCalled();
  expect(startTurn.mock.lastCall?.[0]).toMatchObject({
    level: 'frontier',
    reason: 'judged',
    judgeModel: 'claude:haiku-5.5',
    judgeVersion: 'rubric-1',
    judgeLevel: 'frontier',
    judgeMs: 900,
    previousLevel: 'light',
  });
});

test('a lower verdict keeps the level, and the record has both', async () => {
  const { deps, startTurn } = setup('mid');
  const small = { ...request('renombra la variable'), verdict: saying('light') };
  expect(await routeTurn(deps, small)).toMatchObject(MID);
  expect(startTurn.mock.lastCall?.[0]).toMatchObject({ level: 'mid', judgeLevel: 'light' });
});

test('a thread on the strongest level is not judged again', async () => {
  const { deps, route, startTurn } = setup('frontier', { tier: 'efficient', difficulty: 0 });
  expect(await routeTurn(deps, request('arregla el login'))).toMatchObject(FRONTIER);
  expect(route).not.toHaveBeenCalled();
  expect(startTurn.mock.lastCall?.[0]).toMatchObject({ reason: 'on-top' });
});

test.each(['a judge', 'nobody'])('a stuck agent moves up when %s judged', async (who) => {
  const { deps, startTurn } = setup('mid');
  const failed = { id: 'c', name: 'Bash', input: '{}', output: 'Exit code 1' };
  deps.engine = () => null;
  deps.recentToolCalls = async () => [failed, failed, failed];
  const verdict = who === 'a judge' ? saying('light') : undefined;
  expect(await routeTurn(deps, { ...request('prueba otra cosa'), verdict })).toMatchObject(
    FRONTIER,
  );
  expect(startTurn.mock.lastCall?.[0]).toMatchObject({ reason: 'stuck', level: 'frontier' });
});

test('the engine’s own signals move a thread up', async () => {
  const { deps } = setup('mid', { tier: 'capable', difficulty: 0.01 });
  expect(await routeTurn(deps, request('sigue fallando el test'))).toMatchObject(FRONTIER);
});

test('a reply that only says to go on keeps the level and asks nothing', async () => {
  const { deps, route } = setup('light', { tier: 'capable', difficulty: 1 });
  expect(await routeTurn(deps, request('sí, hazlo'))).toMatchObject(LIGHT);
  expect(route).not.toHaveBeenCalled();
});

test('without an answer a new thread gets the strongest level and an old one keeps its own', async () => {
  const ask = request('arregla el login');
  expect(await routeTurn(setup(undefined).deps, ask)).toMatchObject(FRONTIER);
  expect(await routeTurn(setup('mid').deps, ask)).toMatchObject(MID);
  const notInstalled = { ...setup(undefined).deps, engine: () => null };
  expect(await routeTurn(notInstalled, ask)).toMatchObject(FRONTIER);
});

test('a record that fails leaves the choice as the message shows it', async () => {
  const { deps } = setup(undefined, { tier: 'efficient', difficulty: 0.2 });
  deps.startTurn = async () => Promise.reject(new Error('database is locked'));
  expect(await routeTurn(deps, request('arregla el login'))).toEqual({
    ...MID,
    messageId: 'm1',
    level: 'mid',
  });
});

test('nothing is recorded for a choice the runner no longer waits for, or cannot start', async () => {
  const { deps, startTurn } = setup(undefined, { tier: 'efficient', difficulty: 0.2 });
  deps.recordModel = vi.fn(async () => 'm1');
  await expect(routeTurn(deps, request('arregla el login'), -1)).rejects.toThrow('too late');
  await expect(routeTurn(deps, { ...request('arregla el login'), providers: [] })).rejects.toThrow(
    'no model',
  );
  expect(deps.recordModel).not.toHaveBeenCalled();
  expect(startTurn).not.toHaveBeenCalled();
});

test('a start that goes on with the last turn keeps its choice and records none', async () => {
  const { deps, route, startTurn } = setup('mid');
  deps.lastTurn = async () => ({ ...LIGHT, level: 'light', messageId: 'm0', startedAt: '' });
  expect(await routeTurn(deps, request('x', true))).toEqual({ ...LIGHT, messageId: null });
  expect(route).not.toHaveBeenCalled();
  expect(startTurn).not.toHaveBeenCalled();

  // Its Claude Code cannot run that model any more: another one is chosen.
  const older = { ...request('x', true), unavailableModels: [LIGHT.model] };
  expect(await routeTurn(deps, older)).toMatchObject(MID);
});
