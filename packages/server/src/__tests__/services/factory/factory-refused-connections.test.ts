/**
 * A refused connection shown on the run with the host's name (openspec
 * factory-definition-and-measurement, task 3.8): the sandbox's denial path,
 * from a sandboxed command's stored result in the thread. The step that
 * records it is tested in `factory-action-provider.test.ts`.
 */
import { beforeEach, describe, expect, test } from 'bun:test';

import { refusedConnectionsSince } from '../../../services/factory/engine/factory-thread-waits.js';
import {
  createTestDb,
  seedMessage,
  seedProject,
  seedThread,
  seedToolCall,
} from '../../helpers/test-db.js';

/** What Claude Code appends to the result of a sandboxed command that was refused a host. */
const refusedOutput = (host: string) =>
  [
    `npm ERR! request to https://${host}/left-pad failed, reason: 403`,
    '<sandbox_violations>',
    `deny network-outbound ${host}:443 (not in allowedDomains)`,
    '</sandbox_violations>',
  ].join('\n');

describe('refusedConnectionsSince (the stored tool results)', () => {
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
    seedThread(testDb.db, { id: 't1', projectId: 'p1', userId: 'alice' });
    seedThread(testDb.db, { id: 't2', projectId: 'p1', userId: 'alice' });
    const message = (id: string, threadId: string, timestamp: string) =>
      seedMessage(testDb.db, { id, threadId, role: 'assistant', timestamp });
    message('m-old', 't1', '2026-01-01T00:00:00.000Z');
    message('m-new', 't1', '2026-01-02T00:00:00.000Z');
    message('m-new-2', 't1', '2026-01-02T00:01:00.000Z');
    message('m-other', 't2', '2026-01-02T00:00:00.000Z');
    seedToolCall(testDb.db, {
      id: 'tc-old',
      messageId: 'm-old',
      name: 'Bash',
      output: refusedOutput('old.example'),
    });
    seedToolCall(testDb.db, {
      id: 'tc-new',
      messageId: 'm-new',
      name: 'Bash',
      output: refusedOutput('registry.npmjs.org'),
    });
    seedToolCall(testDb.db, {
      id: 'tc-again',
      messageId: 'm-new-2',
      name: 'Bash',
      output: refusedOutput('registry.npmjs.org'),
    });
    seedToolCall(testDb.db, { id: 'tc-fine', messageId: 'm-new-2', name: 'Bash', output: 'ok' });
    seedToolCall(testDb.db, {
      id: 'tc-other',
      messageId: 'm-other',
      name: 'Bash',
      output: refusedOutput('other.example'),
    });
  });

  test("reads the thread's refusals since the step started, each host once", async () => {
    expect(await refusedConnectionsSince('t1', '2026-01-01T12:00:00.000Z')).toEqual([
      { host: 'registry.npmjs.org', port: 443 },
    ]);
  });

  test('a thread with no refusal since then has none', async () => {
    expect(await refusedConnectionsSince('t1', '2026-01-03T00:00:00.000Z')).toEqual([]);
  });
});
