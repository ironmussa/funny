import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTestDb } from '../../helpers/test-db.js';

/** Tokens are encrypted with the keyring: keep it out of ~/.funny. */
export function useTemporaryKeyring(): void {
  process.env.FUNNY_DATA_DIR = mkdtempSync(join(tmpdir(), 'funny-github-connection-'));
}

/** A fresh migrated database as the server's own. */
export async function useTestDb() {
  const testDb = createTestDb();
  const { setConnection } = await import('../../../db/index.js');
  setConnection({
    db: testDb.db,
    schema: testDb.schema,
    sqlite: testDb.sqlite,
    mode: 'sqlite',
    close: async () => testDb.sqlite.close(),
  });
  return testDb;
}

/** Trips kept in memory, with the database's take-once behavior. */
export function memoryTripStorage() {
  const data = new Map<string, string>();
  return {
    data,
    put: async (key: string, value: string) => void data.set(key, value),
    take: async (key: string) => {
      const value = data.get(key) ?? null;
      data.delete(key);
      return value;
    },
  };
}
