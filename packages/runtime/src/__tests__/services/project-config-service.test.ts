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
    updateConfig(dir, {
      postCreate: [...(config.postCreate ?? []), 'bun run codegen'],
    });
    expect(JSON.parse(readFileSync(join(dir, '.funny.json'), 'utf8'))).toEqual({
      postCreate: [{ cmd: 'bun install', queue: 'install' }, 'bun run codegen'],
      setup: { concurrency: 3, queues: { install: 1 } },
    });
  });
});
