import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { clearLegacyDefaultProfileOnce } from '../embedded-browser/legacy-profile.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('clearLegacyDefaultProfileOnce', () => {
  test('clears the shared default profile on the first start only', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'funny-legacy-profile-'));
    dirs.push(dataDir);
    let clears = 0;
    const clearDefaultProfile = async () => {
      clears += 1;
    };

    expect(await clearLegacyDefaultProfileOnce({ dataDir, clearDefaultProfile })).toBe('cleared');
    expect(await clearLegacyDefaultProfileOnce({ dataDir, clearDefaultProfile })).toBe(
      'already-cleared',
    );
    expect(clears).toBe(1);
  });

  test('a failed clear leaves no marker, so the next start tries again', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'funny-legacy-profile-'));
    dirs.push(dataDir);
    await expect(
      clearLegacyDefaultProfileOnce({
        dataDir,
        clearDefaultProfile: async () => Promise.reject(new Error('busy')),
      }),
    ).rejects.toThrow('busy');
    let cleared = false;
    await clearLegacyDefaultProfileOnce({
      dataDir,
      clearDefaultProfile: async () => {
        cleared = true;
      },
    });
    expect(cleared).toBe(true);
  });
});
