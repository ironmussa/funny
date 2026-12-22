import { beforeEach, describe, expect, test } from 'bun:test';

import type { SandboxError, SandboxProvider, TemplateRef } from '@funny/sandbox';
import { createSandboxProviderRegistry } from '@funny/sandbox';
import { fakeSandboxProviderEntry } from '@funny/sandbox/providers/fake';
import { expectOk } from '@funny/sandbox/testing';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { createInfraConnectionService } from '../../../services/thread-sandboxes/infra-connections.js';
import { createProjectSandboxSettingsService } from '../../../services/thread-sandboxes/project-sandbox-settings.js';
import { createTemplatePrewarmer } from '../../../services/thread-sandboxes/template-prewarm.js';
import { createTestDb, seedProject } from '../../helpers/test-db.js';

const registry = expectOk(createSandboxProviderRegistry([fakeSandboxProviderEntry()]));
const ready: TemplateRef = { providerId: 'fake', ref: 'funny-runner-x' };

let connections: ReturnType<typeof createInfraConnectionService>;
let asked: string[];
let clock: number;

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
  seedProject(testDb.db, { id: 'p2', userId: 'alice', path: '/tmp/other' });
  connections = createInfraConnectionService(registry);
  asked = [];
  clock = 1_000;
});

const connect = async (label: string) =>
  expectOk(await connections.add('alice', { provider: 'fake', label, credential: 'fake-valid' }))
    .id;

const choose = async (projectId: string, connectionId: string) =>
  expectOk(
    await createProjectSandboxSettingsService(connections).save('alice', projectId, {
      mode: 'sandbox',
      connectionId,
    }),
  );

const prewarmer = (build: () => ResultAsync<TemplateRef, SandboxError>) =>
  createTemplatePrewarmer({
    connections,
    templates: async () => ({
      ensure: (connectionId: string, _provider: SandboxProvider) => {
        asked.push(connectionId);
        return build();
      },
    }),
    now: () => clock,
  });

describe('template prewarm', () => {
  test('builds once for a connection two projects chose, never for an unused one', async () => {
    const used = await connect('used');
    await connect('unused');
    await choose('p1', used);
    await choose('p2', used);
    const warm = prewarmer(() => okAsync(ready));
    await (
      await warm.pass()
    ).builds;
    await (
      await warm.pass()
    ).builds;
    expect(asked).toEqual([used]);
  });

  test('a connection chosen later is picked up by a later pass', async () => {
    const warm = prewarmer(() => okAsync(ready));
    await (
      await warm.pass()
    ).builds;
    expect(asked).toEqual([]);
    const id = await connect('late');
    await choose('p1', id);
    await (
      await warm.pass()
    ).builds;
    expect(asked).toEqual([id]);
  });

  test('a pass does not wait for the build, nor start a second one meanwhile', async () => {
    await choose('p1', await connect('slow'));
    const started = Promise.withResolvers<void>();
    const warm = prewarmer(() => {
      started.resolve();
      return new ResultAsync(new Promise(() => {}));
    });
    await warm.pass();
    await started.promise;
    await warm.pass();
    // A second build would be asked for within the same few microtasks as the first.
    await Bun.sleep(10);
    expect(asked).toHaveLength(1);
  });

  test('a failed build is tried again only after half an hour', async () => {
    await choose('p1', await connect('flaky'));
    const warm = prewarmer(() => errAsync({ kind: 'provider', message: 'no capacity' }));
    await (
      await warm.pass()
    ).builds;
    clock += 29 * 60_000;
    await (
      await warm.pass()
    ).builds;
    expect(asked).toHaveLength(1);
    clock += 60_000;
    await (
      await warm.pass()
    ).builds;
    expect(asked).toHaveLength(2);
  });

  test('nothing is built when sandboxes cannot install this build', async () => {
    await choose('p1', await connect('any'));
    const warm = createTemplatePrewarmer({ connections, templates: async () => null });
    await (
      await warm.pass()
    ).builds;
    expect(asked).toEqual([]);
  });
});
