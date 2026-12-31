import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FunnyProjectConfig } from '@funny/shared';

import { getConfig, updateConfig } from '../../services/project-config-service.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function project(config: FunnyProjectConfig): string {
  const dir = mkdtempSync(join(tmpdir(), 'funny-config-'));
  dirs.push(dir);
  writeFileSync(join(dir, '.funny.json'), JSON.stringify(config));
  return dir;
}

describe('updateConfig (worktree-setup-queue)', () => {
  test('saving postCreate keeps the setup block and the queues entries name', () => {
    const dir = project({
      postCreate: [{ cmd: 'bun install', queue: 'install' }],
      setup: { concurrency: 3, queues: { install: 1 } },
    });
    const config = getConfig(dir);
    expect(
      updateConfig(dir, {
        postCreate: [...(config.postCreate ?? []), 'bun run codegen'],
      }).isOk(),
    ).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, '.funny.json'), 'utf8'))).toEqual({
      postCreate: [{ cmd: 'bun install', queue: 'install' }, 'bun run codegen'],
      setup: { concurrency: 3, queues: { install: 1 } },
    });
  });
});

describe('updateConfig on a file funny cannot read', () => {
  test('refuses with its errors and leaves the file as it was', () => {
    // Regression: the invalid file was read as {} and replaced, erasing every
    // field the settings form does not show.
    const dir = mkdtempSync(join(tmpdir(), 'funny-config-'));
    dirs.push(dir);
    const raw = JSON.stringify({ postCreate: ['bun install', 3], automations: [{ name: 'x' }] });
    writeFileSync(join(dir, '.funny.json'), raw);

    const result = updateConfig(dir, { envFiles: ['.env'] });

    expect(result.isErr()).toBe(true);
    expect(result._unsafeUnwrapErr().type).toBe('CONFLICT');
    expect(result._unsafeUnwrapErr().message).toContain('postCreate[1]');
    expect(readFileSync(join(dir, '.funny.json'), 'utf8')).toBe(raw);
  });
});

describe('updateConfig keeps what the settings form does not show', () => {
  test('declared checks, and entries funny ignores, stay as written', () => {
    // A malformed lenient key reads as absent: saving must not erase it.
    const written = { checks: { test: 'sh t.sh', lint: 3 }, worktree: 'x', other: { a: 1 } };
    const dir = mkdtempSync(join(tmpdir(), 'funny-config-'));
    dirs.push(dir);
    writeFileSync(join(dir, '.funny.json'), JSON.stringify(written));
    expect(updateConfig(dir, { envFiles: ['.env'] }).isOk()).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, '.funny.json'), 'utf8'))).toEqual({
      ...written,
      envFiles: ['.env'],
    });
  });
});
