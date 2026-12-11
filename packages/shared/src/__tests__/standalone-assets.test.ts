import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import {
  STANDALONE_ASSETS_ENV,
  standaloneAssetPath,
  standaloneAssetsDir,
} from '../lib/standalone-assets';

const saved = process.env[STANDALONE_ASSETS_ENV];

afterEach(() => {
  if (saved === undefined) delete process.env[STANDALONE_ASSETS_ENV];
  else process.env[STANDALONE_ASSETS_ENV] = saved;
});

describe('standalone assets', () => {
  test('keeps the build’s own path outside a standalone executable', () => {
    delete process.env[STANDALONE_ASSETS_ENV];
    expect(standaloneAssetsDir()).toBeNull();
    expect(standaloneAssetPath('/repo/packages/client/dist', 'client')).toBe(
      '/repo/packages/client/dist',
    );
  });

  test('resolves beside the executable when FUNNY_STANDALONE_ASSETS_DIR is set', () => {
    process.env[STANDALONE_ASSETS_ENV] = '/opt/funny/funny-assets';
    expect(standaloneAssetsDir()).toBe('/opt/funny/funny-assets');
    expect(standaloneAssetPath('/unused', 'defaults', 'setup', 'x.md')).toBe(
      join('/opt/funny/funny-assets', 'defaults', 'setup', 'x.md'),
    );
  });

  test('treats an empty FUNNY_STANDALONE_ASSETS_DIR as unset', () => {
    process.env[STANDALONE_ASSETS_ENV] = '';
    expect(standaloneAssetsDir()).toBeNull();
  });
});
