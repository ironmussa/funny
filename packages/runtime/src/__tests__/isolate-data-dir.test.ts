/**
 * The preload never lets a test run keep an inherited data directory: tests
 * delete folders under it, and on a runner it holds the runner's $HOME.
 */
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('a test run leaves the data directory it inherits alone', async () => {
  const live = mkdtempSync(join(tmpdir(), 'funny-live-data-'));
  const work = join(live, 'home', 'funny', 'work.txt');
  mkdirSync(join(live, 'home', 'funny'), { recursive: true });
  writeFileSync(work, 'unpushed');
  try {
    const run = Bun.spawn(
      [
        process.execPath,
        'test',
        './src/__tests__/services/agent-job-manager.test.ts',
        '-t',
        'the secrets a command can read',
      ],
      {
        cwd: join(import.meta.dir, '../..'),
        env: { ...process.env, FUNNY_DATA_DIR: live },
        stdout: 'ignore',
        stderr: 'ignore',
      },
    );
    expect(await run.exited).toBe(0);
    expect(existsSync(work)).toBe(true);
  } finally {
    rmSync(live, { recursive: true, force: true });
  }
}, 30_000);
