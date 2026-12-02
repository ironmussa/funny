import { describe, expect, test } from 'bun:test';
import { existsSync } from 'fs';
import { join } from 'path';

import { NATIVE_GIT_DIR } from '../../app/native-git-status.js';

describe('NATIVE_GIT_DIR', () => {
  // Regression: the path went one level above `packages/`, so the settings
  // screen said the source package was missing and offered no build.
  test('points at the native-git source package of this checkout', () => {
    expect(existsSync(join(NATIVE_GIT_DIR, 'Cargo.toml'))).toBe(true);
  });
});
