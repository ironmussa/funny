import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import {
  setStandaloneAssetsDir,
  standaloneAssetPath,
  standaloneAssetsDir,
} from '../lib/standalone-assets';

afterEach(() => setStandaloneAssetsDir(null));

describe('standalone assets', () => {
  test('keeps the build’s own path outside a standalone executable', () => {
    expect(standaloneAssetsDir()).toBeNull();
    expect(standaloneAssetPath('/repo/packages/client/dist', 'client')).toBe(
      '/repo/packages/client/dist',
    );
  });

  test('resolves beside the executable once its entry sets the folder', () => {
    setStandaloneAssetsDir('/opt/funny/funny-assets');
    expect(standaloneAssetsDir()).toBe('/opt/funny/funny-assets');
    expect(standaloneAssetPath('/unused', 'defaults', 'setup', 'x.md')).toBe(
      join('/opt/funny/funny-assets', 'defaults', 'setup', 'x.md'),
    );
  });

  test('ignores an inherited environment variable', () => {
    process.env.FUNNY_STANDALONE_ASSETS_DIR = '/elsewhere/funny-assets';
    process.env.FUNNY_ASSETS_DIR = '/tmp/previews';
    try {
      expect(standaloneAssetsDir()).toBeNull();
    } finally {
      delete process.env.FUNNY_STANDALONE_ASSETS_DIR;
      delete process.env.FUNNY_ASSETS_DIR;
    }
  });
});
