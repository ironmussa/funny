import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const MARKER_FILENAME = 'embedded-browser-legacy-profile-cleared';

/**
 * Before each funny user had their own embedded browser profile (#578), every
 * user's persistent tabs shared the `default` one, so it holds site logins of
 * several accounts mixed together. Clear it once, the first time an updated
 * desktop app starts, and leave a marker so later starts do not clear it again
 * (a runner from before the update may still use it).
 */
export async function clearLegacyDefaultProfileOnce(opts: {
  dataDir: string;
  clearDefaultProfile: () => Promise<void>;
}): Promise<'cleared' | 'already-cleared'> {
  const marker = join(opts.dataDir, MARKER_FILENAME);
  if (existsSync(marker)) return 'already-cleared';
  await opts.clearDefaultProfile();
  mkdirSync(dirname(marker), { recursive: true });
  writeFileSync(marker, `${new Date().toISOString()}\n`, { mode: 0o600 });
  return 'cleared';
}
