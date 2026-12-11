/**
 * `.funny/factory.yaml` loader, effective-settings resolution, and member
 * override drop tests (openspec factory-definition-and-measurement, tasks 2.4–2.7).
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { ok } from 'neverthrow';

import { loadFactoryDefinition } from '../../../services/factory/flow/index.js';
import {
  applyFactoryDefinition,
  createFactorySettingsService,
  getWatchedFactory,
} from '../../../services/factory/settings/index.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

describe('loadFactoryDefinition', () => {
  test('reads .funny/factory.yaml at the default-branch head commit only', async () => {
    const readCalls: Array<{ path: string; ref: string }> = [];
    const loaded = (
      await loadFactoryDefinition({
        readDefaultBranchFile: () => Promise.resolve(ok(null)),
        defaultBranchHead: () => Promise.resolve(ok({ branch: 'main', sha: 'def456' })),
        readFileAt: (path, ref) => {
          readCalls.push({ path, ref });
          return Promise.resolve(ok('max_concurrent: 4\nauto_merge: all\n'));
        },
      })
    )._unsafeUnwrap();

    expect(readCalls).toEqual([{ path: '.funny/factory.yaml', ref: 'def456' }]);
    expect(loaded).toEqual({
      status: 'valid',
      commit: 'def456',
      definition: { max_concurrent: 4, auto_merge: 'all' },
    });
  });

  test('returns absent when the file does not exist on the default branch', async () => {
    const loaded = (
      await loadFactoryDefinition({
        readDefaultBranchFile: () => Promise.resolve(ok(null)),
        defaultBranchHead: () => Promise.resolve(ok({ branch: 'main', sha: 'def456' })),
        readFileAt: () => Promise.resolve(ok(null)),
      })
    )._unsafeUnwrap();

    expect(loaded).toEqual({ status: 'absent', commit: 'def456', definition: null });
  });

  test('returns invalid with errors on unknown or member-only keys', async () => {
    const loaded = (
      await loadFactoryDefinition({
        readDefaultBranchFile: () => Promise.resolve(ok('enabled: true\n')),
      })
    )._unsafeUnwrap();

    expect(loaded.status).toBe('invalid');
    if (loaded.status === 'invalid') {
      expect(loaded.errors[0]).toContain('enabled');
    }
  });
});

describe('factory settings save, overriddenFields and dropOverride', () => {
  beforeEach(async () => {
    const testDb = createTestDb();
    const { setConnection } = await import('../../../db/index.js');
    setConnection({
      db: testDb.db,
      schema: testDb.schema,
      sqlite: testDb.sqlite,
      mode: 'sqlite',
      close: async () => testDb.sqlite.close(),
    });
    seedProject(testDb.db, { id: 'p1', userId: 'alice' });
  });

  test('records overridden fields on save, applies repo defaults to un-overridden fields, and drops an override cleanly', async () => {
    const svc = createFactorySettingsService();
    (await svc.save('alice', 'p1', { enabled: false, maxConcurrent: 6 }))._unsafeUnwrap();

    const factoryId = (await svc.factoryId('alice', 'p1'))._unsafeUnwrap()!;
    const watched = (await getWatchedFactory(factoryId))!;
    expect(watched.overriddenFields?.has('maxConcurrent')).toBe(true);
    expect(watched.overriddenFields?.has('autoMerge')).toBe(false);

    // Repo sets max_concurrent: 4 and auto_merge: all -> member's maxConcurrent (6) wins, repo's autoMerge ('all') applies.
    const effective1 = applyFactoryDefinition(
      watched,
      { max_concurrent: 4, auto_merge: 'all' },
      'sha-abc',
    );
    expect(effective1.maxConcurrent).toBe(6);
    expect(effective1.autoMerge).toBe('all');
    expect(effective1.definitionCommit).toBe('sha-abc');

    // Member drops override for maxConcurrent -> repo's max_concurrent (4) now applies.
    (await svc.dropOverride('alice', 'p1', 'maxConcurrent'))._unsafeUnwrap();
    const watched2 = (await getWatchedFactory(factoryId))!;
    expect(watched2.overriddenFields?.has('maxConcurrent')).toBe(false);

    const effective2 = applyFactoryDefinition(
      watched2,
      { max_concurrent: 4, auto_merge: 'all' },
      'sha-abc',
    );
    expect(effective2.maxConcurrent).toBe(4);
    expect(effective2.autoMerge).toBe('all');
  });
});
