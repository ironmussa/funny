import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { db } from '../../../db/index.js';
import { autoMigrate } from '../../../db/migrate.js';
import { endTurn, startTurn } from '../../../services/model-router/turn-log.js';
import {
  installMemoryDatabase,
  seedMessage,
  seedProject,
  seedThread,
  seedUser,
} from '../../helpers/test-db.js';

const SCRIPT = join(
  import.meta.dir,
  '../../../../../../scripts/model-router/export-training-data.ts',
);
const dir = mkdtempSync(join(tmpdir(), 'funny-export-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const exported = (user: string, out: string, file: string) =>
  spawnSync(process.execPath, [SCRIPT, '--user', user, '--out', out, '--db', file], {
    encoding: 'utf8',
  });

test('a user’s turns come out with their message, the verdict, the end and what came next', async () => {
  const sqlite = await installMemoryDatabase();
  await autoMigrate();
  seedUser(db, 'u1', { username: 'ana' });
  seedUser(db, 'u2', { username: 'bea' });
  seedProject(db, { id: 'p1' });
  const turnOf = async (threadId: string, userId: string, messageId: string) => {
    await startTurn({
      threadId,
      messageId,
      userId,
      provider: 'claude',
      model: 'haiku-5.5',
      level: 'light',
      reason: 'judged',
      judgeModel: 'claude:haiku-5.5',
      judgeVersion: 'rubric-1',
      judgeLevel: 'light',
      judgeMs: 900,
      costBefore: 0,
    });
    await endTurn(threadId, 'completed');
  };
  const say = (id: string, threadId: string, content: string, model: string, second: number) =>
    seedMessage(db, {
      id,
      threadId,
      role: 'user',
      content,
      model,
      timestamp: `2027-01-02T00:00:0${second}.000Z`,
    });
  seedThread(db, { id: 't1', projectId: 'p1', userId: 'u1' });
  seedThread(db, { id: 't2', projectId: 'p1', userId: 'u2' });
  say('m1', 't1', 'renombra foo', 'haiku-5.5', 1);
  await turnOf('t1', 'u1', 'm1');
  say('m2', 't1', 'no quedó bien', 'opus-5.6', 2);
  say('m3', 't2', 'secreto de bea', 'haiku-5.5', 1);
  await turnOf('t2', 'u2', 'm3');

  const file = join(dir, 'data.db');
  writeFileSync(file, sqlite.serialize());
  const out = join(dir, 'turns.jsonl');
  expect(exported('ana', out, file).stderr).toBe('');
  const text = readFileSync(out, 'utf8');
  expect(text.trim().split('\n')).toHaveLength(1);
  expect(JSON.parse(text)).toMatchObject({
    message: 'renombra foo',
    judgeModel: 'claude:haiku-5.5',
    judgeLevel: 'light',
    level: 'light',
    model: 'haiku-5.5',
    state: 'completed',
    nextMessage: 'no quedó bien',
    userPickedNext: 'opus-5.6',
  });
  if (process.platform !== 'win32') expect(statSync(out).mode & 0o777).toBe(0o600);
  // It never writes over a file.
  expect(exported('ana', out, file).status).toBe(2);
});
