import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BrowserHost } from '../../services/browser-automation/browser-host.js';
import { profileChromeMajor } from '../../services/browser-automation/profile-version.js';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'funny-profile-version-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A profile as Chromium leaves it: `Last Version` and `Default/Preferences`. */
function profileWith(lastVersion: string | null, prefsVersion: string | null): string {
  const dir = tempDir();
  if (lastVersion) writeFileSync(join(dir, 'Last Version'), lastVersion);
  if (prefsVersion) {
    mkdirSync(join(dir, 'Default'));
    writeFileSync(
      join(dir, 'Default', 'Preferences'),
      JSON.stringify({ extensions: { last_chrome_version: prefsVersion }, profile: {} }),
    );
  }
  return dir;
}

describe('profileChromeMajor', () => {
  test('null for a new profile', async () => {
    expect(await profileChromeMajor(tempDir())).toBeNull();
  });

  test('the newest of Last Version and the preferences stamp', async () => {
    // A crashed older Chromium already rewrote Last Version; the preferences keep the newer one.
    expect(await profileChromeMajor(profileWith('145.0.7632.6', '149.0.7827.55'))).toBe(149);
    expect(await profileChromeMajor(profileWith('150.0.1.2', '149.0.7827.55'))).toBe(150);
    expect(await profileChromeMajor(profileWith(null, 'garbage'))).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('BrowserHost.launch on a newer profile', () => {
  test('regression: refuses an older Chromium instead of letting it crash with SIGTRAP', async () => {
    // Playwright's chromium-1228 (149) was removed, the runner fell back to
    // chromium-1208 (145), and every launch on the profile 149 wrote died.
    const bin = join(tempDir(), 'chrome');
    const started = join(tempDir(), 'started');
    writeFileSync(
      bin,
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Chromium 145.0.7632.6"; exit 0; fi\ntouch ${started}\nexit 133\n`,
    );
    chmodSync(bin, 0o755);
    const profileDir = profileWith('145.0.7632.6', '149.0.7827.55');

    const result = await BrowserHost.launch({
      binary: bin,
      profileDir,
      port: 1,
      windowWidth: 800,
      windowHeight: 600,
      onExit: () => {},
    });

    expect(result.isErr()).toBe(true);
    const message = result.isErr() ? result.error.message : '';
    expect(message).toStartWith('browser-profile-newer:');
    expect(message).toContain('Chromium 149');
    expect(message).toContain('Chromium 145');
    expect(message).toContain('bunx playwright install chromium');
    expect(await Bun.file(started).exists()).toBe(false);
  });
});
