import { beforeEach, describe, expect, test } from 'bun:test';

import {
  createRunnerTemplateManager,
  createSandboxProviderRegistry,
  resolveRunnerBuild,
} from '@funny/sandbox';
import { createFakeSandboxProvider, fakeSandboxProviderEntry } from '@funny/sandbox/providers/fake';
import { expectOk } from '@funny/sandbox/testing';

import { createInfraConnectionService } from '../../../services/thread-sandboxes/infra-connections.js';
import { sqlTemplateLedger } from '../../../services/thread-sandboxes/template-ledger.js';
import { createTestDb } from '../../helpers/test-db.js';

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
});

const buildOf = (letter: string) =>
  expectOk(resolveRunnerBuild({ FUNNY_BUILD_COMMIT: letter.repeat(40) }));

describe('template ledger', () => {
  test("keeps each connection's templates apart and records one once", async () => {
    expectOk(await sqlTemplateLedger.record('c1', { ref: 'sn_1', version: 'v1' }));
    expectOk(await sqlTemplateLedger.record('c1', { ref: 'sn_1', version: 'v2' }));
    expectOk(await sqlTemplateLedger.record('c2', { ref: 'sn_1', version: 'v1' }));
    expectOk(await sqlTemplateLedger.forget('c2', 'sn_1'));
    expect(expectOk(await sqlTemplateLedger.list('c1'))).toEqual([{ ref: 'sn_1', version: 'v2' }]);
    expect(expectOk(await sqlTemplateLedger.list('c2'))).toEqual([]);
  });

  test('after a restart on a new commit the server deletes its own template only', async () => {
    const [mine, next] = [buildOf('a'), buildOf('b')];
    const account = createFakeSandboxProvider('fake-valid', { templates: ['another-server'] });
    const ensure = async (build: typeof mine) =>
      expectOk(
        await createRunnerTemplateManager(build, sqlTemplateLedger).ensure('c1', account, 'base'),
      );
    await ensure(mine);
    const current = await ensure(next);
    expect((await account.resolveTemplate(mine.version)).isErr()).toBe(true);
    expect((await account.resolveTemplate('another-server')).isOk()).toBe(true);
    expect(expectOk(await sqlTemplateLedger.list('c1'))).toEqual([
      { ref: current.ref, version: next.version },
    ]);
  });

  test('removing a connection forgets its templates', async () => {
    const registry = expectOk(createSandboxProviderRegistry([fakeSandboxProviderEntry()]));
    const connections = createInfraConnectionService(registry);
    const { id } = expectOk(
      await connections.add('alice', { provider: 'fake', label: 'x', credential: 'fake-valid' }),
    );
    expectOk(await sqlTemplateLedger.record(id, { ref: 'sn_1', version: 'v1' }));
    expectOk(await connections.remove('alice', id));
    expect(expectOk(await sqlTemplateLedger.list(id))).toEqual([]);
  });
});
