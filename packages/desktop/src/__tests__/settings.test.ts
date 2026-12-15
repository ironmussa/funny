import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_DESKTOP_SETTINGS,
  loadDesktopSettings,
  relayDescriptorDirs,
  resolveDataDir,
  resolveSettingsPath,
  resolveTargetOrigin,
  saveDesktopSettings,
  validateRemoteServerUrl,
} from '../settings.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'funny-desktop-settings-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('validateRemoteServerUrl', () => {
  test('accepts https origins and normalizes trailing paths', () => {
    expect(validateRemoteServerUrl('https://funny.example.com')).toEqual({
      ok: true,
      origin: 'https://funny.example.com',
    });
    expect(validateRemoteServerUrl('https://funny.example.com:8443/app/')).toEqual({
      ok: true,
      origin: 'https://funny.example.com:8443',
    });
  });

  test('accepts http only on loopback hosts', () => {
    expect(validateRemoteServerUrl('http://127.0.0.1:3001')).toEqual({
      ok: true,
      origin: 'http://127.0.0.1:3001',
    });
    expect(validateRemoteServerUrl('http://localhost:5173')).toEqual({
      ok: true,
      origin: 'http://localhost:5173',
    });
    expect(validateRemoteServerUrl('http://[::1]:3001')).toEqual({
      ok: true,
      origin: 'http://[::1]:3001',
    });
  });

  test('refuses insecure http remote URLs with an explanation', () => {
    const result = validateRemoteServerUrl('http://funny.example.com');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('loopback');
    }
  });

  test('refuses malformed URLs, non-http protocols, and embedded credentials', () => {
    expect(validateRemoteServerUrl('')).toMatchObject({ ok: false });
    expect(validateRemoteServerUrl('not a url')).toMatchObject({ ok: false });
    expect(validateRemoteServerUrl('file:///etc/passwd')).toMatchObject({ ok: false });
    expect(validateRemoteServerUrl('javascript:alert(1)')).toMatchObject({ ok: false });
    expect(
      validateRemoteServerUrl(['https://', 'user', ':', 'pass', '@funny.example.com'].join('')),
    ).toMatchObject({
      ok: false,
    });
  });
});

describe('loadDesktopSettings & saveDesktopSettings', () => {
  test('returns defaults when settings file does not exist', () => {
    const dir = createTempDir();
    expect(loadDesktopSettings(dir)).toEqual(DEFAULT_DESKTOP_SETTINGS);
  });

  test('persists valid settings with 0600 permissions and reloads them', () => {
    const dir = createTempDir();
    const saved = saveDesktopSettings(dir, {
      serverMode: 'remote',
      remoteServerUrl: 'https://funny.example.com/threads',
      startLocalRunner: false,
      embeddedBrowserEnabled: false,
    });

    expect(saved.ok).toBe(true);
    expect(loadDesktopSettings(dir)).toEqual({
      serverMode: 'remote',
      remoteServerUrl: 'https://funny.example.com',
      localServerPort: 3001,
      startLocalRunner: false,
      embeddedBrowserEnabled: false,
    });

    if (process.platform !== 'win32') {
      const mode = statSync(resolveSettingsPath(dir)).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });

  test('refuses saving an insecure remote URL and leaves existing settings unchanged', () => {
    const dir = createTempDir();
    const result = saveDesktopSettings(dir, {
      serverMode: 'remote',
      remoteServerUrl: 'http://funny.example.com',
    });
    expect(result.ok).toBe(false);
    expect(loadDesktopSettings(dir)).toEqual(DEFAULT_DESKTOP_SETTINGS);
  });

  test('refuses remote mode without a remote URL', () => {
    const dir = createTempDir();
    const result = saveDesktopSettings(dir, { serverMode: 'remote' });
    expect(result.ok).toBe(false);
  });

  test('falls back to defaults on corrupt JSON or tampered insecure remote URL', () => {
    const dir = createTempDir();
    writeFileSync(resolveSettingsPath(dir), '{not-valid-json', 'utf8');
    expect(loadDesktopSettings(dir)).toEqual(DEFAULT_DESKTOP_SETTINGS);

    writeFileSync(
      resolveSettingsPath(dir),
      JSON.stringify({ serverMode: 'remote', remoteServerUrl: 'http://evil.example.com' }),
      'utf8',
    );
    expect(loadDesktopSettings(dir)).toMatchObject({
      serverMode: 'local',
      remoteServerUrl: null,
    });
  });

  test('resolves target origin and data directory', () => {
    expect(resolveTargetOrigin(DEFAULT_DESKTOP_SETTINGS)).toBe('http://127.0.0.1:3001');
    expect(
      resolveTargetOrigin({
        ...DEFAULT_DESKTOP_SETTINGS,
        serverMode: 'remote',
        remoteServerUrl: 'https://funny.example.com',
      }),
    ).toBe('https://funny.example.com');
    expect(resolveDataDir({ FUNNY_DATA_DIR: '/tmp/custom-funny' })).toBe('/tmp/custom-funny');
  });
});

describe('relayDescriptorDirs', () => {
  const home = '/home/u';
  test('only the app data dir when the app starts its own runner', () => {
    expect(relayDescriptorDirs('/data/desk', {}, home)).toEqual({
      dirs: ['/data/desk'],
      warning: null,
    });
  });

  test('regression: dev mode with another data dir also writes in the runner dir and warns', () => {
    const result = relayDescriptorDirs(
      '/data/desk',
      { FUNNY_DESKTOP_DEV_URL: 'https://localhost:5173' },
      home,
    );
    expect(result.dirs).toEqual(['/data/desk', '/home/u/.funny']);
    expect(result.warning).toContain('/home/u/.funny');
  });

  test('dev mode honours FUNNY_RUNNER_DATA_DIR and is quiet when the dirs match', () => {
    const env = { FUNNY_DESKTOP_DEV_URL: 'https://localhost:5173', FUNNY_RUNNER_DATA_DIR: '/r' };
    expect(relayDescriptorDirs('/data/desk', env, home).dirs).toEqual(['/data/desk', '/r']);
    expect(relayDescriptorDirs('/r/', env, home)).toEqual({ dirs: ['/r/'], warning: null });
  });
});
