import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SECRET_FILE = 'runner-auth-secret';

/**
 * The secret an instance's server and runner share when no `.env` gives one (a
 * new clone has none, and the server refuses to start without it). Made once and
 * kept in the instance's data directory: the runner's stored key derives from it.
 */
export function ensureRunnerSecret(dataDir: string): string {
  const path = join(dataDir, SECRET_FILE);
  const stored = existsSync(path) ? readFileSync(path, 'utf-8').trim() : '';
  if (stored) return stored;
  const secret = randomBytes(32).toString('hex');
  writeFileSync(path, `${secret}\n`, { mode: 0o600 });
  return secret;
}
