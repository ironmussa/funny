import { beforeEach, describe, expect, test } from 'bun:test';

import { setConnection } from '../../db/index.js';
import { createRule, findMatch } from '../../services/permission-rules-service.js';
import { createTestDb } from '../helpers/test-db.js';

const { sqlite, db, schema } = createTestDb();
const owner = { userId: 'u1', projectPath: '/repo', toolName: 'Bash' };
const decisionFor = async (toolInput: string) =>
  (await findMatch({ ...owner, toolInput }))._unsafeUnwrap()?.decision ?? null;

beforeEach(() => {
  setConnection({ db, schema, sqlite, mode: 'sqlite', close: async () => sqlite.close() });
  sqlite.exec('DELETE FROM permission_rules');
});

describe('a saved Bash rule', () => {
  test('an allow covers its program with its arguments, not a command chained after it', async () => {
    await createRule({ ...owner, pattern: 'git', decision: 'allow' });
    expect(await decisionFor('git status')).toBe('allow');
    expect(await decisionFor('git status; touch other')).toBeNull();
    expect(await decisionFor('gitleaks detect')).toBeNull();
  });

  test('a deny covers every command that starts like it', async () => {
    await createRule({ ...owner, pattern: 'git push', decision: 'deny' });
    expect(await decisionFor('git push && ls')).toBe('deny');
  });

  test('a rule without a pattern covers every command', async () => {
    await createRule({ ...owner, decision: 'allow' });
    expect(await decisionFor('a; b')).toBe('allow');
  });
});
