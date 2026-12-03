import { expect, test } from 'bun:test';
import { homedir } from 'os';
import { join, resolve } from 'path';

import { execute } from '../git/process.js';

/** Regression: worktree tests filled the developer's ~/.gitconfig with entries. */
test('tests do not use the global git config of the developer', async () => {
  const { stdout } = await execute('git', [
    'config',
    '--global',
    '--show-origin',
    '--get',
    'user.email',
  ]);
  expect(stdout).toContain('test@example.com');
  expect(resolve(process.env.GIT_CONFIG_GLOBAL!)).not.toBe(join(homedir(), '.gitconfig'));
});
