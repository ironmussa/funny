import { beforeEach, expect, mock, test, vi } from 'bun:test';

import type { UtilityModelSetting } from '@funny/shared/contracts/profile';
import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type { RuntimeThreadRecord } from '../../services/server-interfaces.js';
import type { UtilityGenerationOptions, UtilityModelError } from '../../services/utility-model.js';
import { unmockedExport } from '../helpers/unmocked-export.js';

const generate = vi.fn(
  (_options: UtilityGenerationOptions): ResultAsync<string, UtilityModelError> => okAsync('B'),
);
const loadSetting = vi.fn(async (_userId: string): Promise<UtilityModelSetting | null> => null);
mock.module('../../services/utility-model.js', () => ({
  runUtilityGeneration: generate,
  loadUtilityModel: loadSetting,
  describeUtilityModelError: (error: UtilityModelError) => error.kind,
  UTILITY_SESSION_ISOLATION: unmockedExport,
}));

const { judgeMessage } = await import('../../services/agent-startup/auto-model-judge.js');

// SAFETY: the judge reads these fields of a thread and no other.
const thread = { id: 't1', userId: 'u1', runtime: 'local' } as RuntimeThreadRecord;

beforeEach(() => {
  vi.clearAllMocks();
  generate.mockImplementation(() => okAsync('B'));
  loadSetting.mockImplementation(async () => null);
});

test.each([
  ['A', 'light'],
  ['B.', 'mid'],
  [' **C**', 'frontier'],
  ['I would say A', undefined],
  ['Blue is a better color', undefined],
  ['', undefined],
])('the answer %p is the level %p', async (answer, level) => {
  generate.mockImplementation(() => okAsync(answer));
  expect((await judgeMessage('fix the typo', thread))?.level).toBe(level as 'mid');
});

test('Haiku 5.5 judges by default, and the verdict says who it was', async () => {
  const verdict = await judgeMessage('a veces se cobra dos veces', thread);
  expect(verdict).toMatchObject({ model: 'claude:haiku-5.5', version: 'rubric-1' });
  const asked = generate.mock.calls[0]?.[0];
  expect(asked).toMatchObject({ userId: 'u1', timeoutMs: 3_000 });
  expect(asked?.prompt).toContain('a veces se cobra dos veces');
});

test('the message goes only to the utility model the user chose', async () => {
  const ollama = { provider: 'ollama', model: 'qwen3' } as const;
  loadSetting.mockImplementation(async () => ollama);
  expect((await judgeMessage('x', thread))?.model).toBe('ollama:qwen3');
  expect(generate.mock.lastCall?.[0].setting).toEqual(ollama);

  // A whole Codex start for each question is too slow, and nobody else gets the message.
  loadSetting.mockImplementation(async () => ({ provider: 'codex', model: 'gpt-5.6-luna' }));
  expect(await judgeMessage('x', thread)).toBeUndefined();
  expect(generate).toHaveBeenCalledTimes(1);
});

test('a sandbox judges with its own Claude, without the owner’s setting', async () => {
  await judgeMessage('x', { ...thread, runtime: 'sandbox' });
  expect(loadSetting).not.toHaveBeenCalled();
  expect(generate.mock.calls[0]?.[0].setting?.provider).toBe('claude');
});

test('no failure stops the start', async () => {
  generate.mockImplementation(() => errAsync({ kind: 'timeout', message: 'late' }));
  expect(await judgeMessage('x', thread)).toBeUndefined();
  loadSetting.mockImplementation(async () => Promise.reject(new Error('server is gone')));
  expect(await judgeMessage('x', thread)).toBeUndefined();
  expect(await judgeMessage('x', undefined)).toBeUndefined();
});
