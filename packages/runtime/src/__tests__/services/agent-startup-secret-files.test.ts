/**
 * Secret files (openspec agent-secret-requests, delivery `file`): what the
 * runner writes before an agent start, where, with which mode, what it keeps
 * for redaction, and the 24-hour sweep. Runs in a temporary home.
 */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SECRET_FILE_TTL_MS } from '@funny/shared/contracts/secret-requests';

// Like the other agent tool tests: the real logger stays out of the import graph.
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  listSecretFiles,
  removeThreadSecretFiles,
  secretFilesDirFor,
  sweepSecretFiles,
  takeSecretFiles,
} from '../../services/agent-startup/secret-files.js';

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'funny-secret-files-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const reply = (files: unknown[]) => async () => ({
  type: 'data:secret_files_take_response',
  files,
});

describe('takeSecretFiles', () => {
  test('writes each value to its own owner-only file and returns it for redaction', async () => {
    const taken = (
      await takeSecretFiles(
        { threadId: 't1', userId: 'u1', home },
        reply([{ requestId: 'r1', name: 'STRIPE_KEY', value: 'sk_value_123' }]),
      )
    )._unsafeUnwrap();
    const file = join(secretFilesDirFor('u1', 't1', home), 'r1');
    expect(taken.dir).toBe(secretFilesDirFor('u1', 't1', home));
    expect(readFileSync(file, 'utf8')).toBe('sk_value_123');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(taken.values).toEqual([{ name: 'STRIPE_KEY', value: 'sk_value_123' }]);
  });

  test('keeps redacting files written by an earlier start', async () => {
    await takeSecretFiles(
      { threadId: 't1', userId: 'u1', home },
      reply([{ requestId: 'r1', name: 'STRIPE_KEY', value: 'sk_value_123' }]),
    );
    const later = (
      await takeSecretFiles({ threadId: 't1', userId: 'u1', home }, reply([]))
    )._unsafeUnwrap();
    expect(later.values).toEqual([{ name: 'STRIPE_KEY', value: 'sk_value_123' }]);
  });

  test('every later start lists the live files by name, id and expiry, never the value', async () => {
    await takeSecretFiles(
      { threadId: 't1', userId: 'u1', home },
      reply([{ requestId: 'r1', name: 'DIGITALOCEAN_TOKEN', value: 'dop_value_123' }]),
    );
    const dir = secretFilesDirFor('u1', 't1', home);
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'r1.name')).mode & 0o777).toBe(0o600);
    }
    const later = (
      await takeSecretFiles({ threadId: 't1', userId: 'u1', home }, reply([]))
    )._unsafeUnwrap();
    const written = statSync(join(dir, 'r1')).mtimeMs;
    expect(later.files).toEqual([
      {
        requestId: 'r1',
        name: 'DIGITALOCEAN_TOKEN',
        expiresAt: new Date(written + SECRET_FILE_TTL_MS).toISOString(),
      },
    ]);
    expect(JSON.stringify(later.files)).not.toContain('dop_value_123');
  });

  test('an expired file is not listed, and one without a kept name is listed unnamed', async () => {
    const dir = secretFilesDirFor('u1', 't1', home);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'legacy'), 'legacy-value-1');
    writeFileSync(join(dir, 'stale'), 'stale-value-1');
    writeFileSync(join(dir, 'stale.name'), 'STALE');
    const past = (Date.now() - SECRET_FILE_TTL_MS - 60_000) / 1000;
    utimesSync(join(dir, 'stale'), past, past);

    const files = await listSecretFiles(dir);
    expect(files.map((f) => [f.requestId, f.name])).toEqual([['legacy', null]]);
  });

  test('refuses a request id that could leave the directory', async () => {
    const taken = (
      await takeSecretFiles(
        { threadId: 't1', userId: 'u1', home },
        reply([{ requestId: '../escape', name: 'X', value: 'v' }]),
      )
    )._unsafeUnwrap();
    expect(taken.values).toEqual([]);
    expect(existsSync(join(home, '.funny', 'secret-files', 'u1', 'escape'))).toBe(false);
  });

  test('an older server or a failed request starts without new files', async () => {
    const failing = async () => {
      throw new Error('operation is not allowed');
    };
    const taken = (
      await takeSecretFiles({ threadId: 't1', userId: 'u1', home }, failing)
    )._unsafeUnwrap();
    expect(taken.values).toEqual([]);
  });

  test('ids are shape-checked', () => {
    expect(() => secretFilesDirFor('../u', 't1', home)).toThrow();
  });
});

describe('cleanup', () => {
  test('the sweep removes files older than their lifetime and empty folders', async () => {
    await takeSecretFiles(
      { threadId: 't1', userId: 'u1', home },
      reply([
        { requestId: 'old', name: 'A', value: 'old-value-1' },
        { requestId: 'new', name: 'B', value: 'new-value-1' },
      ]),
    );
    const dir = secretFilesDirFor('u1', 't1', home);
    const past = (Date.now() - SECRET_FILE_TTL_MS - 60_000) / 1000;
    utimesSync(join(dir, 'old'), past, past);

    expect((await sweepSecretFiles(Date.now(), home)).removed).toBe(1);
    expect(existsSync(join(dir, 'old'))).toBe(false);
    expect(existsSync(join(dir, 'old.name'))).toBe(false);
    expect(existsSync(join(dir, 'new'))).toBe(true);
    expect(existsSync(join(dir, 'new.name'))).toBe(true);

    expect((await sweepSecretFiles(Date.now() + SECRET_FILE_TTL_MS + 60_000, home)).removed).toBe(
      1,
    );
    expect(existsSync(dir)).toBe(false);
  });

  test("a thread's files go with its workspace", async () => {
    await takeSecretFiles(
      { threadId: 't1', userId: 'u1', home },
      reply([{ requestId: 'r1', name: 'A', value: 'value-1234' }]),
    );
    await removeThreadSecretFiles('u1', 't1', home);
    expect(existsSync(secretFilesDirFor('u1', 't1', home))).toBe(false);
  });
});

describe('what the server answered', () => {
  test('a refusal marks secret requests unsupported, and an answer marks them supported again', async () => {
    const { resetSecretRequestsSupport, secretRequestsSupported } =
      await import('../../services/agent-startup/secret-requests-support.js');
    resetSecretRequestsSupport();
    await takeSecretFiles({ threadId: 't1', userId: 'u1', home }, async () => {
      throw new Error('operation is not allowed');
    });
    expect(secretRequestsSupported()).toBe(false);
    await takeSecretFiles({ threadId: 't1', userId: 'u1', home }, reply([]));
    expect(secretRequestsSupported()).toBe(true);
    resetSecretRequestsSupport();
  });
});
