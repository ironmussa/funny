import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import {
  chromeMajorFor,
  chromiumMissingMessage,
  findInstalledChromium,
  playwrightBrowserRoots,
} from '../../services/browser-automation/browser-host.js';

const dirs: string[] = [];
function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pw-browsers-'));
  dirs.push(dir);
  return dir;
}
function touch(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '');
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('playwrightBrowserRoots', () => {
  test('on Windows, includes the reported root and %LOCALAPPDATA%\\ms-playwright', () => {
    const roots = playwrightBrowserRoots(
      'C:\\Users\\u\\AppData\\Local\\ms-playwright\\chromium-1228\\chrome-win64\\chrome.exe',
      { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
      'win32',
      'C:\\Users\\u',
    );
    expect(roots[0]).toBe('C:\\Users\\u\\AppData\\Local\\ms-playwright');
    expect(roots.some((r) => r.includes('.cache'))).toBe(false);
  });

  test('on macOS, uses ~/Library/Caches/ms-playwright', () => {
    const roots = playwrightBrowserRoots(undefined, {}, 'darwin', '/Users/u');
    expect(roots).toEqual([join('/Users/u', 'Library', 'Caches', 'ms-playwright')]);
  });
});

describe('chromiumMissingMessage', () => {
  test('says what to run, what was expected and where it looked', () => {
    const message = chromiumMissingMessage('win32', 'C:\\pw\\chromium-1228\\chrome.exe', [
      'C:\\pw',
    ]);
    expect(message).toContain('browser-unavailable');
    expect(message).toContain('`bunx playwright install chromium`');
    expect(message).toContain('Expected: C:\\pw\\chromium-1228\\chrome.exe');
    expect(message).toContain('Searched: C:\\pw');
  });

  test('on Linux, the install command also installs the shared libraries', () => {
    expect(chromiumMissingMessage('linux', undefined, ['/home/u/.cache/ms-playwright'])).toContain(
      'bunx playwright install --with-deps chromium',
    );
  });
});

describe('findInstalledChromium', () => {
  test('finds an older Windows revision when Playwright expects a newer one', async () => {
    const root = tempRoot();
    const installed = join(root, 'chromium-1208', 'chrome-win64', 'chrome.exe');
    touch(installed);
    const reported = join(root, 'chromium-1228', 'chrome-win64', 'chrome.exe');
    expect(await findInstalledChromium([root], reported)).toBe(installed);
  });

  test('picks the newest revision that exists', async () => {
    const root = tempRoot();
    touch(join(root, 'chromium-900', 'chrome-linux64', 'chrome'));
    const newest = join(root, 'chromium-1100', 'chrome-linux64', 'chrome');
    touch(newest);
    expect(await findInstalledChromium([root])).toBe(newest);
  });

  test('returns null when no root holds a binary', async () => {
    expect(await findInstalledChromium([join(tempRoot(), 'missing')])).toBeNull();
  });
});

describe('chromeMajorFor', () => {
  // On Windows `chrome.exe --version` prints nothing and opens a visible
  // browser window, so the version must come from the install folder.
  test('on Windows, reads the version from disk and never runs the binary', async () => {
    const root = tempRoot();
    const binary = join(root, 'chrome-win64', 'chrome.exe');
    touch(binary);
    touch(join(root, 'chrome-win64', '149.0.7827.55.manifest'));
    let ran = false;
    const major = await chromeMajorFor(binary, 'win32', async () => {
      ran = true;
      return '';
    });
    expect(major).toBe(149);
    expect(ran).toBe(false);
  });

  test("on Windows, reads system Chrome's version folder", async () => {
    const root = tempRoot();
    const binary = join(root, 'Application', 'chrome.exe');
    touch(binary);
    mkdirSync(join(root, 'Application', '158.0.8127.107'));
    expect(await chromeMajorFor(binary, 'win32', async () => '')).toBe(158);
  });

  test('elsewhere, parses `--version`', async () => {
    expect(await chromeMajorFor('/x/chrome', 'linux', async () => 'Chromium 147.0.1.2')).toBe(147);
  });
});
