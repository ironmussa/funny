import { afterEach, describe, expect, test } from 'bun:test';

import { processError, type DomainError } from '@funny/shared/errors';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import type { PushedBackup } from '../../services/sandbox-backup-git.js';
import {
  announceRestoredWork,
  createSandboxBackups,
  type SandboxBackupDeps,
} from '../../services/sandbox-backup.js';
import { resetServices, setServices } from '../../services/service-registry.js';
import { createServiceProviderFake } from '../helpers/builders.js';

const target = { threadId: 't1', userId: 'u1', cwd: '/work/app' };
type PushInput = Parameters<SandboxBackupDeps['push']>[0];

function setup(overrides: Partial<SandboxBackupDeps> = {}) {
  const pushes: PushInput[] = [];
  const told: string[] = [];
  const backups = createSandboxBackups({
    isSandbox: () => true,
    githubToken: async () => ({ token: 'ghs_app', repo: 'acme/app' }),
    isPrivate: async () => true,
    allowsPublic: () => false,
    push: (input) => {
      pushes.push(input);
      return okAsync<PushedBackup, DomainError>({ fingerprint: `f${pushes.length}`, pushed: true });
    },
    tellFailure: async (_target, message) => {
      told.push(message);
    },
    ...overrides,
  });
  return { backups, pushes, told };
}

describe('sandbox backups', () => {
  test("copies to the repository of the thread's token, with it out of the command line", async () => {
    const { backups, pushes } = setup();
    expect((await backups.backup(target)).isOk()).toBe(true);
    await backups.backup(target);
    expect(pushes[0]!.remote.url).toBe('https://github.com/acme/app.git');
    expect(pushes[0]!.remote.url).not.toContain('ghs_app');
    expect(pushes.map((push) => push.previous)).toEqual([undefined, 'f1']);
  });

  test('never copies outside a sandbox', async () => {
    const { backups, pushes } = setup({ isSandbox: () => false, intervalMs: 1 });
    expect((await backups.backup(target)).isErr()).toBe(true);
    backups.watch(target);
    await Bun.sleep(10);
    expect(pushes).toHaveLength(0);
  });

  test('requests made during a copy share one that starts after it', async () => {
    let running = 0;
    let most = 0;
    let count = 0;
    const { backups } = setup({
      push: () =>
        ResultAsync.fromSafePromise(
          (async () => {
            count++;
            most = Math.max(most, ++running);
            await Bun.sleep(5);
            running--;
            return { fingerprint: `f${count}`, pushed: true };
          })(),
        ),
    });
    await Promise.all([1, 2, 3, 4].map(() => backups.backup(target)));
    expect({ count, most }).toEqual({ count: 2, most: 1 });
  });

  test('tells the owner once while copies fail, and again after one worked', async () => {
    const outcomes = [false, false, true, false];
    const { backups, told } = setup({
      push: () =>
        outcomes.shift()
          ? okAsync<PushedBackup, DomainError>({ fingerprint: 'f', pushed: true })
          : errAsync<PushedBackup, DomainError>(processError('push declined', 1)),
    });
    const results: boolean[] = [];
    for (let i = 0; i < 4; i++) results.push((await backups.backup(target)).isOk());
    expect(results).toEqual([false, false, true, false]);
    expect(told).toEqual(['push declined', 'push declined']);
  });

  test('a sandbox without access to the repository says so instead of failing silently', async () => {
    const { backups, told, pushes } = setup({ githubToken: async () => null });
    expect((await backups.backup(target)).isErr()).toBe(true);
    expect(told).toHaveLength(1);
    expect(pushes).toHaveLength(0);
  });

  test('a public repository gets no copy unless the owner chose it, and the owner is told', async () => {
    const isPrivate = async () => false;
    const refused = setup({ isPrivate });
    expect((await refused.backups.backup(target)).isErr()).toBe(true);
    expect(refused.pushes).toHaveLength(0);
    expect(refused.told).toEqual([expect.stringContaining('public')]);

    const chosen = setup({ isPrivate, allowsPublic: () => true });
    expect((await chosen.backups.backup(target)).isOk()).toBe(true);
    expect(chosen.pushes).toHaveLength(1);
  });

  test('a repository made public between copies gets no more of them', async () => {
    const answers = [true, false];
    const { backups, pushes } = setup({ isPrivate: async () => answers.shift() ?? false });
    expect((await backups.backup(target)).isOk()).toBe(true);
    expect((await backups.backup(target)).isErr()).toBe(true);
    expect(pushes).toHaveLength(1);
  });

  test('a repository that cannot be checked gets no copy', async () => {
    const { backups, pushes } = setup({
      isPrivate: async () => {
        throw new Error('GitHub answered 502');
      },
    });
    expect((await backups.backup(target)).isErr()).toBe(true);
    expect(pushes).toHaveLength(0);
  });

  test('copies at intervals while the agent works, until its run ends', async () => {
    const { backups, pushes } = setup({ intervalMs: 5 });
    backups.watch(target);
    await Bun.sleep(40);
    expect(pushes.length).toBeGreaterThan(0);
    backups.unwatch(target.threadId);
    await Bun.sleep(10);
    const copied = pushes.length;
    await Bun.sleep(30);
    expect(pushes).toHaveLength(copied);
  });

  test('a restarted agent has one timer: the end of its run stops the copies', async () => {
    const { backups, pushes } = setup({ intervalMs: 5 });
    backups.watch(target);
    backups.watch(target);
    backups.unwatch(target.threadId);
    await Bun.sleep(30);
    expect(pushes).toHaveLength(0);
  });

  test('a token that cannot be fetched is a failure the owner reads', async () => {
    const { backups, told, pushes } = setup({
      githubToken: async () => {
        throw new Error('the server is away');
      },
    });
    expect((await backups.backup(target)).isErr()).toBe(true);
    expect(told).toEqual([expect.stringContaining('the server is away')]);
    expect(pushes).toHaveLength(0);
  });

  test('one failed copy does not stop the next ones', async () => {
    let failures = 1;
    const { backups } = setup({
      push: () =>
        failures-- > 0
          ? errAsync<PushedBackup, DomainError>(processError('push declined', 1))
          : okAsync<PushedBackup, DomainError>({ fingerprint: 'f', pushed: true }),
    });
    const [first, waiting] = await Promise.all([backups.backup(target), backups.backup(target)]);
    expect([first.isOk(), waiting.isOk()]).toEqual([false, true]);
  });
});

describe('what the owner is told of a new sandbox', () => {
  afterEach(resetServices);

  const cardsWith = (saveThreadEvent: (...card: unknown[]) => Promise<void>) =>
    setServices(createServiceProviderFake({ threadEvents: { saveThreadEvent } }));

  test('whether the work came back, and of when it is', async () => {
    const cards: unknown[][] = [];
    cardsWith(async (...card) => void cards.push(card));
    const savedAt = '2026-12-28T10:00:00.000Z';
    await announceRestoredWork('u1', 't1', { found: true, savedAt });
    await announceRestoredWork('u1', 't1', { found: false });
    expect(cards).toEqual([
      ['t1', 'sandbox:recovered', { found: true, savedAt }],
      ['t1', 'sandbox:recovered', { found: false }],
    ]);
  });

  test('a card that cannot be stored does not fail the restore', async () => {
    cardsWith(async () => {
      throw new Error('the server is away');
    });
    expect(await announceRestoredWork('u1', 't1', { found: false })).toBeUndefined();
  });
});
