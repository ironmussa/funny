import { describe, test, expect, vi, beforeEach, afterEach, mock } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  existsSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mocks = (() => ({
  requireThreadCwd: vi.fn(),
}))();

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

mock.module('../../utils/route-helpers.js', () => ({
  requireThreadCwd: mocks.requireThreadCwd,
}));

import { canCreateSymlinks } from '@funny/test-kit';
import { ok, err } from 'neverthrow';

import { uploadFile } from '../../services/thread-service/upload.js';

describe('uploadFile', () => {
  let cwd: string;

  beforeEach(() => {
    vi.clearAllMocks();
    cwd = mkdtempSync(join(tmpdir(), 'funny-upload-test-'));
    mocks.requireThreadCwd.mockResolvedValue(ok(cwd));
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  test.skipIf(!canCreateSymlinks())(
    'does not write through a link the branch tracks at .funny or in it',
    async () => {
      const outside = mkdtempSync(join(tmpdir(), 'funny-upload-outside-'));
      const attach = () =>
        uploadFile({
          threadId: 't-1',
          userId: 'u-1',
          provider: 'claude',
          filename: 'notes.txt',
          contentBase64: Buffer.from('hello').toString('base64'),
        });
      try {
        symlinkSync(outside, join(cwd, '.funny'));
        expect((await attach()).isErr()).toBe(true);
        expect(readdirSync(outside)).toEqual([]);

        rmSync(join(cwd, '.funny'));
        writeFileSync(join(outside, 'victim'), 'original');
        mkdirSync(join(cwd, '.funny', 'uploads'), { recursive: true });
        symlinkSync(join(outside, 'victim'), join(cwd, '.funny', 'uploads', '.gitignore'));
        expect((await attach()).isErr()).toBe(true);
        expect(readFileSync(join(outside, 'victim'), 'utf8')).toBe('original');
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    },
  );

  test('returns error when thread cwd cannot be resolved', async () => {
    mocks.requireThreadCwd.mockResolvedValue(
      err({ type: 'NOT_FOUND', message: 'Thread not found' }),
    );

    const result = await uploadFile({
      threadId: 'missing',
      userId: 'u-1',
      provider: 'claude',
      filename: 'notes.txt',
      contentBase64: Buffer.from('hello').toString('base64'),
    });

    expect(result.isErr()).toBe(true);
  });

  test('returns internal error when disk write fails', async () => {
    // A regular file as the cwd: creating the uploads dir under it fails on
    // every platform (a path like /proc/self/mem is creatable on Windows).
    const fileCwd = join(cwd, 'not-a-directory');
    writeFileSync(fileCwd, 'x');
    mocks.requireThreadCwd.mockResolvedValue(ok(fileCwd));

    const result = await uploadFile({
      threadId: 't-1',
      userId: 'u-1',
      provider: 'claude',
      filename: 'notes.txt',
      contentBase64: Buffer.from('hello').toString('base64'),
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.type).toBe('INTERNAL');
      expect(result.error.message).toContain('write');
    }
  });

  test('returns 400 for empty decoded content', async () => {
    const result = await uploadFile({
      threadId: 't-1',
      userId: 'u-1',
      provider: 'claude',
      filename: 'empty.txt',
      contentBase64: Buffer.from('').toString('base64'),
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.type).toBe('BAD_REQUEST');
      expect(result.error.message).toContain('Empty');
    }
  });

  test('returns 400 when file exceeds provider upload limit', async () => {
    const huge = Buffer.alloc(26 * 1024 * 1024, 1);

    const result = await uploadFile({
      threadId: 't-1',
      userId: 'u-1',
      provider: 'claude',
      filename: 'huge.bin',
      contentBase64: huge.toString('base64'),
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.type).toBe('BAD_REQUEST');
      expect(result.error.message).toContain('too large');
    }
  });

  test('writes file under .funny/uploads and returns relative path', async () => {
    const content = 'attachment payload';
    const result = await uploadFile({
      threadId: 't-1',
      userId: 'u-1',
      provider: 'claude',
      filename: 'my notes.txt',
      contentBase64: Buffer.from(content).toString('base64'),
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.path).toBe(join('.funny', 'uploads', 't-1', 'my_notes.txt'));
      expect(result.value.size).toBe(content.length);
    }

    const fullPath = join(cwd, '.funny', 'uploads', 't-1', 'my_notes.txt');
    expect(readFileSync(fullPath, 'utf8')).toBe(content);
  });

  test('git ignores the uploads and nothing else of .funny', async () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
    const attach = async () =>
      (
        await uploadFile({
          threadId: 't-1',
          userId: 'u-1',
          provider: 'claude',
          filename: 'notes.txt',
          contentBase64: Buffer.from('hello').toString('base64'),
        })
      )._unsafeUnwrap();
    git('init', '-q');

    await attach();
    expect(git('status', '--porcelain', '-uall')).toBe('');
    expect(existsSync(join(cwd, '.funny', '.gitignore'))).toBe(false);

    mkdirSync(join(cwd, '.funny', 'automations'));
    writeFileSync(join(cwd, '.funny', 'automations', 'x.yaml'), 'name: x\n');
    writeFileSync(join(cwd, '.funny', '.gitignore'), 'local/\n');
    await attach();

    expect(git('status', '--porcelain', '-uall').trim().split('\n')).toEqual([
      '?? .funny/.gitignore',
      '?? .funny/automations/x.yaml',
    ]);
    expect(readFileSync(join(cwd, '.funny', '.gitignore'), 'utf8')).toBe('local/\n');
  });

  test('sanitizes path traversal in browser filename', async () => {
    const result = await uploadFile({
      threadId: 't-1',
      userId: 'u-1',
      provider: 'claude',
      filename: '../../../etc/passwd',
      contentBase64: Buffer.from('safe').toString('base64'),
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.path).toBe(join('.funny', 'uploads', 't-1', 'passwd'));
    }
    expect(existsSync(join(cwd, 'etc', 'passwd'))).toBe(false);
    expect(existsSync(join(cwd, '.funny', 'uploads', 't-1', 'passwd'))).toBe(true);
  });
});
