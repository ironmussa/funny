import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import * as symbols from '@funny/core/symbols';
import { internal } from '@funny/shared/errors';
import { errAsync } from 'neverthrow';

import { log } from '../../lib/logger.js';
import { gitFilesCacheSize, invalidateGitFilesCache } from '../../utils/git-files.js';

const UNPARSABLE = '// does not parse';
const { extractSymbols } = symbols;
mock.module('@funny/core/symbols', () => ({
  ...symbols,
  extractSymbols: (content: string, filePath: string) =>
    content === UNPARSABLE ? errAsync(internal('parse failed')) : extractSymbols(content, filePath),
}));

const { forgetProjectIndex, indexProject, MAX_PROJECT_INDEXES, projectIndexCount, searchSymbols } =
  await import('../../services/symbol-index-service.js');

const dirs: string[] = [];

function makeProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'funny-symbols-'));
  writeFileSync(join(dir, 'a.ts'), 'export function hello() {}\n');
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    forgetProjectIndex(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('symbol index retention', () => {
  test('keeps at most MAX_PROJECT_INDEXES, evicting the least recently used', async () => {
    const projects = Array.from({ length: MAX_PROJECT_INDEXES + 1 }, makeProject);
    const [oldest, second] = projects;
    await indexProject(oldest);
    await indexProject(second);
    // Using the oldest makes `second` the least recently used.
    searchSymbols(oldest, 'hello');
    for (const project of projects.slice(2)) await indexProject(project);

    expect(projectIndexCount()).toBe(MAX_PROJECT_INDEXES);
    expect(searchSymbols(oldest, 'hello').indexed).toBe(true);
    expect(searchSymbols(second, 'hello').indexed).toBe(false);
  });

  test('forgetProjectIndex drops the index of a removed path', async () => {
    const project = makeProject();
    await indexProject(project);
    expect(projectIndexCount()).toBeGreaterThan(0);

    expect(forgetProjectIndex(project)).toBe(true);
    expect(searchSymbols(project, 'hello')).toEqual({
      symbols: [],
      truncated: false,
      indexed: false,
    });
  });

  test('forgetProjectIndex also drops the file listing of the path', async () => {
    invalidateGitFilesCache();
    const project = makeProject();
    await indexProject(project);
    expect(gitFilesCacheSize()).toBe(1);

    forgetProjectIndex(project);
    expect(gitFilesCacheSize()).toBe(0);
  });
});

describe('symbol index parse failures', () => {
  test('one log per run counts the files that failed, and the others are indexed', async () => {
    const lines = (['debug', 'info', 'warn', 'error'] as const).map((level) => spyOn(log, level));
    try {
      const project = makeProject();
      execFileSync('git', ['init', '--quiet'], { cwd: project });
      writeFileSync(join(project, 'broken1.ts'), UNPARSABLE);
      writeFileSync(join(project, 'broken2.ts'), UNPARSABLE);

      await indexProject(project);

      const calls: unknown[][] = lines.flatMap((line) => line.mock.calls);
      const logged = calls.filter((call) => JSON.stringify(call).includes('"symbol-index"'));
      expect(logged).toEqual([
        [
          'Symbol indexing complete',
          expect.objectContaining({ projectPath: project, fileCount: 1, parseFailedCount: 2 }),
        ],
      ]);
      expect(searchSymbols(project, 'hello').symbols).toHaveLength(1);
    } finally {
      for (const line of lines) line.mockRestore();
    }
  });
});
