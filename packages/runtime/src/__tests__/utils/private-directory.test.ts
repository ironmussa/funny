import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ensurePrivateDirectory } from '../../lib/private-directory.js';

describe.skipIf(process.platform === 'win32')('ensurePrivateDirectory', () => {
  let root: string;
  let dir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'private-directory-'));
    dir = join(root, 'funny-user');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('creates the folder for this user only', () => {
    expect(ensurePrivateDirectory(dir)._unsafeUnwrap()).toBe(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  test('takes a folder of its own and closes it to others', () => {
    mkdirSync(dir);
    chmodSync(dir, 0o755);
    expect(ensurePrivateDirectory(dir).isOk()).toBe(true);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  test('refuses a folder every user can write to', () => {
    mkdirSync(dir);
    chmodSync(dir, 0o777);
    expect(ensurePrivateDirectory(dir).isErr()).toBe(true);
  });

  test('refuses a link, even to a folder of its own', () => {
    mkdirSync(join(root, 'elsewhere'));
    symlinkSync(join(root, 'elsewhere'), dir);
    expect(ensurePrivateDirectory(dir).isErr()).toBe(true);
  });

  test('refuses a file, and the folder of another user', () => {
    writeFileSync(dir, '');
    expect(ensurePrivateDirectory(dir).isErr()).toBe(true);
    if (process.getuid?.() !== 0) expect(ensurePrivateDirectory('/usr').isErr()).toBe(true);
  });
});
