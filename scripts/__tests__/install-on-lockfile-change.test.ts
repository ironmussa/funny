import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { testSuiteEnv } from '../test-env';

const HOOK = join(import.meta.dir, '../git-hooks/install-on-lockfile-change.sh');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** What the hook prints after a merge that changed bun.lock, on `system`. */
function hookOutput(system: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'funny-post-merge-'));
  dirs.push(dir);
  // Functions stand in for the commands: nothing is installed.
  writeFileSync(
    join(dir, 'hook.sh'),
    [
      'git() { echo bun.lock; }',
      `uname() { echo ${system}; }`,
      'bun() { echo "ran bun $*"; }',
      `. "${HOOK.replaceAll('\\', '/')}"`,
    ].join('\n'),
  );
  const result = spawnSync('sh', ['hook.sh'], {
    cwd: dir,
    encoding: 'utf8',
    env: testSuiteEnv(process.env),
  });
  return result.stdout;
}

test('a merge that changed bun.lock installs the dependencies', () => {
  expect(hookOutput('Linux')).toContain('ran bun install');
});

// bun install from Git Bash left symlinks Node cannot read.
test('from Git Bash it asks for an install from PowerShell instead', () => {
  const output = hookOutput('MINGW64_NT-10.0-26300');
  expect(output).not.toContain('ran bun');
  expect(output).toContain('PowerShell');
});
