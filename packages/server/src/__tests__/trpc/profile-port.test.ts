/**
 * The `profile` tRPC router over the server port (openspec `thread-recap`,
 * task 1.3): the utility model and the recap toggle are saved and read back,
 * default to recaps on with the default model, and an invalid utility model is
 * refused with 400 without changing what was stored.
 */
import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';

import { appRouter, type ApiPorts } from '@funny/api';
import { DEFAULT_AUTO_MODEL_LEVELS } from '@funny/shared/contracts/auto-model';
import { AUTO_MODEL } from '@funny/shared/models';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';

import { getAutoModelLevels } from '../../services/profile-service.js';
import { profilePort } from '../../trpc/ports/profile.js';

const profileOnly = { profile: profilePort };
// SAFETY: this suite only calls `profile.*` procedures, which reach no other port.
const ports = profileOnly as ApiPorts;
const context = (userId: string) => ({
  userId,
  organizationId: null,
  userRole: 'user' as const,
  ports,
});
const caller = (userId = 'alice') => appRouter.createCaller(context(userId));

/** POST `profile.update` over HTTP, so the status the browser sees is checked. */
async function postUpdate(userId: string, input: unknown) {
  const res = await fetchRequestHandler({
    endpoint: '/api/trpc',
    router: appRouter,
    req: new Request('http://x/api/trpc/profile.update', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
    createContext: () => context(userId),
  });
  return res.status;
}

describe('profile router: utility model and thread recap', () => {
  let db: (typeof import('../../db/index.js'))['db'];

  beforeAll(async () => {
    const { initDatabase } = await import('../../db/index.js');
    await initDatabase({ sqlitePath: ':memory:' });
    const { autoMigrate } = await import('../../db/migrate.js');
    await autoMigrate();
    db = (await import('../../db/index.js')).db;
  });

  beforeEach(() => {
    db.run('DELETE FROM user_profiles');
  });

  test('a user with no profile row reads recaps on and the default model', async () => {
    const profile = await caller().profile.get();
    expect(profile.threadRecapEnabled).toBe(true);
    expect(profile.utilityModel).toBeNull();
  });

  test('an existing row saved without the new fields reads the defaults', async () => {
    await caller().profile.update({ gitName: 'Alice' });
    const profile = await caller().profile.get();
    expect(profile.gitName).toBe('Alice');
    expect(profile.threadRecapEnabled).toBe(true);
    expect(profile.utilityModel).toBeNull();
  });

  test('saving both on the first write (insert) reads them back', async () => {
    const saved = await caller().profile.update({
      utilityModel: { provider: 'openai', model: 'gpt-4o' },
      threadRecapEnabled: false,
    });
    expect(saved.utilityModel).toEqual({ provider: 'openai', model: 'gpt-4o' });
    expect(saved.threadRecapEnabled).toBe(false);

    const profile = await caller().profile.get();
    expect(profile.utilityModel).toEqual({ provider: 'openai', model: 'gpt-4o' });
    expect(profile.threadRecapEnabled).toBe(false);
  });

  test('saving on an existing row (update) reads them back, and null clears the model', async () => {
    await caller().profile.update({ gitName: 'Alice' });
    await caller().profile.update({
      utilityModel: {
        provider: 'openai-compatible',
        model: 'qwen',
        baseURL: 'http://localhost:8000/v1',
      },
      threadRecapEnabled: false,
    });
    let profile = await caller().profile.get();
    expect(profile.utilityModel).toEqual({
      provider: 'openai-compatible',
      model: 'qwen',
      baseURL: 'http://localhost:8000/v1',
    });
    expect(profile.threadRecapEnabled).toBe(false);

    await caller().profile.update({ utilityModel: null, threadRecapEnabled: true });
    profile = await caller().profile.get();
    expect(profile.utilityModel).toBeNull();
    expect(profile.threadRecapEnabled).toBe(true);
    expect(profile.gitName).toBe('Alice');
  });

  test('the desktop tools are off by default and the switch saves on insert and update', async () => {
    expect((await caller().profile.get()).desktopToolsEnabled).toBe(false);

    const inserted = await caller().profile.update({ desktopToolsEnabled: true });
    expect(inserted.desktopToolsEnabled).toBe(true);
    expect((await caller().profile.get()).desktopToolsEnabled).toBe(true);

    await caller().profile.update({ gitName: 'Alice' });
    expect((await caller().profile.get()).desktopToolsEnabled).toBe(true);

    await caller().profile.update({ desktopToolsEnabled: false });
    expect((await caller().profile.get()).desktopToolsEnabled).toBe(false);
  });

  test('the desktop panel captures are on by default and the switch saves', async () => {
    expect((await caller().profile.get()).desktopFramesEnabled).toBe(true);

    const inserted = await caller().profile.update({ desktopFramesEnabled: false });
    expect(inserted.desktopFramesEnabled).toBe(false);

    await caller().profile.update({ gitName: 'Alice' });
    expect((await caller().profile.get()).desktopFramesEnabled).toBe(false);

    await caller().profile.update({ desktopFramesEnabled: true });
    expect((await caller().profile.get()).desktopFramesEnabled).toBe(true);
  });

  test('the recap absence defaults to 5 minutes, saves, and refuses values out of range', async () => {
    expect((await caller().profile.get()).threadRecapMinAbsenceMinutes).toBe(5);

    await caller().profile.update({ threadRecapMinAbsenceMinutes: 30 });
    expect((await caller().profile.get()).threadRecapMinAbsenceMinutes).toBe(30);

    await caller().profile.update({ threadRecapMinAbsenceMinutes: 15 });
    expect((await caller().profile.get()).threadRecapMinAbsenceMinutes).toBe(15);

    for (const bad of [0, 1441, 2.5]) {
      await expect(
        caller().profile.update({ threadRecapMinAbsenceMinutes: bad }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect((await caller().profile.get()).threadRecapMinAbsenceMinutes).toBe(15);
  });

  test('one emulator at a time by default; a saved limit is kept and 0 or 9 refused', async () => {
    expect((await caller().profile.get()).deviceMaxEmulators).toBe(1);

    // First write (insert), then an existing row (update).
    expect((await caller().profile.update({ deviceMaxEmulators: 3 })).deviceMaxEmulators).toBe(3);
    await caller().profile.update({ deviceMaxEmulators: 2 });
    await caller().profile.update({ gitName: 'Alice' });

    for (const bad of [0, 9, 1.5]) {
      await expect(caller().profile.update({ deviceMaxEmulators: bad })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
    }
    expect((await caller().profile.get()).deviceMaxEmulators).toBe(2);
  });

  test('the thread message limits: defaults, one changed at a time, out of range refused', async () => {
    const defaults = { chainDepth: 10, perHour: 20, held: 5, length: 20_000 };
    const limits = async () => (await caller().profile.get()).threadMessageLimits;
    expect(await limits()).toEqual(defaults);

    // First write (insert), then an existing row (update).
    await caller().profile.update({ threadMessageLimits: { chainDepth: 15 } });
    expect(await limits()).toEqual({ ...defaults, chainDepth: 15 });
    await caller().profile.update({ threadMessageLimits: { perHour: 50 } });
    await caller().profile.update({ gitName: 'Alice' });

    for (const bad of [{ chainDepth: 0 }, { chainDepth: 51 }, { held: 1.5 }, { length: 100_001 }]) {
      await expect(caller().profile.update({ threadMessageLimits: bad })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
    }
    expect(await limits()).toEqual({ ...defaults, chainDepth: 15, perHour: 50 });
  });

  test('the models agents may start threads on: none chosen, a saved list, unknown or repeated refused', async () => {
    const models = async () => (await caller().profile.get()).agentThreadModels;
    expect(await models()).toBeNull();

    // First write (insert), then an existing row (update).
    const haiku = {
      provider: 'claude' as const,
      model: 'haiku-5.5',
      effort: 'low' as const,
      note: 'simple tasks',
    };
    await caller().profile.update({ agentThreadModels: [haiku] });
    await caller().profile.update({ gitName: 'Alice' });
    expect(await models()).toEqual([haiku]);

    for (const bad of [
      [{ ...haiku, model: 'gpt-x' }],
      [{ ...haiku, provider: 'deepagent' }],
      [{ ...haiku, model: 'haiku', effort: 'max' as const }],
      [haiku, { ...haiku, note: 'again' }],
    ]) {
      await expect(caller().profile.update({ agentThreadModels: bad })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
    }
    expect(await models()).toEqual([haiku]);
    await caller().profile.update({ agentThreadModels: [] });
    expect(await models()).toEqual([]);
  });

  test('the levels of the automatic model: defaults, any provider, one changed at a time', async () => {
    const levels = async () => (await caller().profile.get()).autoModelLevels;
    expect(await levels()).toEqual(DEFAULT_AUTO_MODEL_LEVELS);

    const mid = { provider: 'codex', model: 'gpt-5.6-sol' };
    const light = { provider: 'pi', model: 'zai/glm-5.1' };
    // First write (insert), then an existing row (update).
    await caller().profile.update({ autoModelLevels: { mid } });
    await caller().profile.update({ autoModelLevels: { light } });
    await caller().profile.update({ gitName: 'Alice' });
    expect(await levels()).toEqual({ ...DEFAULT_AUTO_MODEL_LEVELS, light, mid });
    expect(await getAutoModelLevels('alice')).toEqual(await levels());

    for (const bad of [
      { provider: 'claude', model: 'gpt-5.6-sol' },
      { provider: 'not-a-provider', model: 'x' },
      { provider: 'claude', model: AUTO_MODEL },
      { provider: 'claude', model: 'constructor' },
    ]) {
      await expect(
        caller().profile.update({ autoModelLevels: { mid: bad } }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    await caller().profile.update({ autoModelLevels: { light: null } });
    expect(await levels()).toEqual({ ...DEFAULT_AUTO_MODEL_LEVELS, mid });

    // Two saves at once (another tab): neither drops the other's level.
    await Promise.all([
      caller().profile.update({ autoModelLevels: { light } }),
      caller().profile.update({ autoModelLevels: { frontier: mid } }),
    ]);
    expect(await levels()).toEqual({ light, mid, frontier: mid });
  });

  test('an invalid utility model is refused with 400 and the stored value is kept', async () => {
    await caller().profile.update({ utilityModel: { provider: 'anthropic', model: 'claude' } });

    expect(
      await postUpdate('alice', { utilityModel: { provider: 'openai-compatible', model: 'm' } }),
    ).toBe(400);
    expect(
      await postUpdate('alice', { utilityModel: { provider: 'not-a-provider', model: 'x' } }),
    ).toBe(400);
    await expect(
      caller().profile.update({
        utilityModel: { provider: 'openai-compatible', model: 'm' },
        threadRecapEnabled: false,
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    const profile = await caller().profile.get();
    expect(profile.utilityModel).toEqual({ provider: 'anthropic', model: 'claude' });
    expect(profile.threadRecapEnabled).toBe(true);
  });

  test('a stored value the schema refuses reads as the default', async () => {
    await caller().profile.update({ gitName: 'Alice' });
    db.run(
      `UPDATE user_profiles SET utility_model = '{"provider":"not-a-provider","model":"x"}' WHERE user_id = 'alice'`,
    );
    expect((await caller().profile.get()).utilityModel).toBeNull();
  });
});
