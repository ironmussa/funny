import { afterAll } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

/**
 * Creating a worktree adds a `safe.directory` entry to the global git config.
 * Tests get their own, so they neither fill the developer's `~/.gitconfig` nor
 * fail on each other's writes to it when files run in parallel.
 */
const dir = mkdtempSync(join(tmpdir(), 'funny-core-gitconfig-'));
const config = join(dir, 'gitconfig');
writeFileSync(config, '[user]\n\tname = Test\n\temail = test@example.com\n');
process.env.GIT_CONFIG_GLOBAL = config;

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
