/** Titles of new threads: which ones are generated, and what is stored. */
import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type { UtilityModelError } from '../../services/utility-model.js';
import { unmockedExport } from '../helpers/unmocked-export.js';

const SETTING = { provider: 'openai', model: 'small-model' };

const h = {
  loadUtilityModel: vi.fn(async (_userId: string): Promise<unknown> => SETTING),
  runUtilityGeneration: vi.fn(
    (_options: { prompt: string }): ResultAsync<string, UtilityModelError> =>
      okAsync('Fix the login form'),
  ),
  sendRemoteData: vi.fn(async (_type: string, _input: unknown) => ({ applied: true })),
  invalidateThreadCache: vi.fn(),
  warn: vi.fn(),
};

mock.module('../../services/utility-model.js', () => ({
  loadUtilityModel: h.loadUtilityModel,
  runUtilityGeneration: h.runUtilityGeneration,
  describeUtilityModelError: (error: UtilityModelError) => error.kind,
  UTILITY_SESSION_ISOLATION: unmockedExport,
}));
mock.module('../../services/remote-data-channel.js', () => ({
  sendRemoteData: h.sendRemoteData,
}));
mock.module('../../services/remote-thread-data-client.js', () => ({
  invalidateThreadCache: h.invalidateThreadCache,
}));
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: h.warn, error: vi.fn(), debug: vi.fn() },
}));

import { generateThreadTitle } from '../../services/thread-title-generator.js';

const PROMPT = 'please look at the login form, it does not submit when I press enter';

const generateFor = (over: Partial<Parameters<typeof generateThreadTitle>[0]> = {}) =>
  generateThreadTitle({ threadId: 't1', userId: 'u1', title: PROMPT, prompt: PROMPT, ...over });

const sentTitle = () => h.sendRemoteData.mock.calls[0]?.[1];

describe('generateThreadTitle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.runUtilityGeneration.mockImplementation(() => okAsync('Fix the login form'));
    h.sendRemoteData.mockImplementation(async () => ({ applied: true }));
  });

  test("runs on the owner's utility model and replaces the title it read", async () => {
    await generateFor();

    expect(h.loadUtilityModel).toHaveBeenCalledWith('u1');
    expect(h.runUtilityGeneration).toHaveBeenCalledWith(
      expect.objectContaining({ setting: SETTING, userId: 'u1' }),
    );
    expect(h.sendRemoteData).toHaveBeenCalledWith('data:set_generated_title', {
      threadId: 't1',
      expectedTitle: PROMPT,
      title: 'Fix the login form',
    });
    expect(h.invalidateThreadCache).toHaveBeenCalledWith('t1');
  });

  test('replaces a title cut from a long prompt, and reads only its start', async () => {
    const prompt = `${PROMPT}\n${'log line '.repeat(2000)}`;
    await generateFor({ prompt, title: prompt.slice(0, 200) });

    expect(sentTitle()).toMatchObject({ title: 'Fix the login form' });
    expect(h.runUtilityGeneration.mock.calls[0][0].prompt.length).toBeLessThan(4_100);
  });

  test('keeps the attachments block and the slash command around the title', async () => {
    const block = '<referenced-files>\n<file path="a.ts" />\n</referenced-files>';
    const prompt = `/diagnose ${PROMPT}`;
    await generateFor({ prompt, title: `${block}\n\n${prompt}` });

    expect(sentTitle()).toMatchObject({ title: `${block}\n\n/diagnose Fix the login form` });
  });

  test.each([
    ['a title its creator chose', { title: 'Nightly audit' }],
    ['a short prompt', { title: 'Fix the login bug', prompt: 'Fix the login bug' }],
    ['a shell command', { title: `! ${PROMPT}`, prompt: `! ${PROMPT}` }],
    ['a message without text', { title: 'Image', prompt: '' }],
    ['a read-only thread', { readOnly: true }],
    ['a sandbox thread', { runtime: 'sandbox' }],
  ])('asks no model for %s', async (_name, over) => {
    await generateFor(over);

    expect(h.runUtilityGeneration).not.toHaveBeenCalled();
    expect(h.sendRemoteData).not.toHaveBeenCalled();
  });

  test.each([
    ['"Fix the login form."', 'Fix the login form'],
    ['Title: **Fix the login form**\n\nMore text', 'Fix the login form'],
    ['\n# /Fix   the login form', 'Fix the login form'],
  ])('cleans the answer %j', async (answer, title) => {
    h.runUtilityGeneration.mockImplementation(() => okAsync(answer));
    await generateFor();

    expect(sentTitle()).toMatchObject({ title });
  });

  test.each([['  \n '], ['"."'], [`I looked at the form and ${'it is broken '.repeat(20)}`]])(
    'keeps the title when the answer is not one: %j',
    async (answer) => {
      h.runUtilityGeneration.mockImplementation(() => okAsync(answer));
      await generateFor();

      expect(h.sendRemoteData).not.toHaveBeenCalled();
    },
  );

  test('leaves a thread renamed meanwhile alone', async () => {
    h.sendRemoteData.mockImplementation(async () => ({ applied: false }));
    await generateFor();

    expect(h.invalidateThreadCache).not.toHaveBeenCalled();
    expect(h.warn).not.toHaveBeenCalled();
  });

  test('a failure keeps the title and never rejects', async () => {
    h.runUtilityGeneration.mockImplementation(() =>
      errAsync({ kind: 'timeout', message: 'too slow' }),
    );
    await generateFor();
    expect(h.sendRemoteData).not.toHaveBeenCalled();

    h.loadUtilityModel.mockRejectedValueOnce(new Error('no profile'));
    await generateFor();

    // An older server does not know the operation.
    h.runUtilityGeneration.mockImplementation(() => okAsync('Fix the login form'));
    h.sendRemoteData.mockRejectedValueOnce(new Error('unknown operation'));
    await generateFor();

    expect(h.warn).toHaveBeenCalledTimes(3);
  });
});
