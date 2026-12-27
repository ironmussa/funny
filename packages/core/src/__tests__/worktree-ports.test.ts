/**
 * The ports of a worktree (openspec `agent-ports`): recorded in its git
 * directory by the setup, and read back for the commands that run in it.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { executeSync } from '../git/process.js';
import { getWorktreeBasePaths } from '../git/worktree.js';
import { readWorktreePorts, setupWorktree, worktreePortEnv } from '../ports/index.js';

let root: string;
let project: string;

const git = (cwd: string, ...args: string[]) => executeSync('git', args, { cwd });
const portsFile = (name: string) => join(project, '.git/worktrees', name, 'funny-ports.json');

function addWorktree(name: string): string {
  const path = join(getWorktreeBasePaths(project)[0]!, name);
  git(project, 'worktree', 'add', '-q', '-b', name, path);
  return path;
}

const setup = async (worktree: string, run = async (_cmd: string) => {}) =>
  (
    await setupWorktree(project, worktree, undefined, { isPortAvailable: async () => true, run })
  )._unsafeUnwrap();

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-ports-')));
  project = join(root, 'project');
  mkdirSync(project);
  git(project, 'init', '-q');
  git(
    project,
    ...['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one'],
  );
  writeFileSync(
    join(project, '.funny.json'),
    JSON.stringify({ portGroups: [{ name: 'web', basePort: 4173, envVars: ['PORT'] }] }),
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the ports of a worktree', () => {
  test('regression: portGroups without envFiles gives each worktree its own port', async () => {
    const one = addWorktree('one');
    const two = addWorktree('two');
    const result = await setup(one);
    await setup(two);

    expect(result.postCreateErrors).toEqual([]);
    expect(worktreePortEnv(one)).toEqual({ PORT: '4173' });
    expect(worktreePortEnv(two)).toEqual({ PORT: '4174' });
    expect(existsSync(join(one, '.env'))).toBe(false);
    expect(git(one, 'status', '--porcelain').stdout.trim()).toBe('');
  });

  test('a subfolder has the ports of its worktree; the project checkout has none', async () => {
    const one = addWorktree('one');
    await setup(one);
    mkdirSync(join(one, 'packages/web'), { recursive: true });

    expect(worktreePortEnv(join(one, 'packages/web'))).toEqual({ PORT: '4173' });
    expect(worktreePortEnv(project)).toEqual({});
    expect(worktreePortEnv(root)).toEqual({});
  });

  test('git removes the record with the worktree', async () => {
    const one = addWorktree('one');
    await setup(one);
    expect(existsSync(portsFile('one'))).toBe(true);
    git(project, 'worktree', 'remove', '--force', one);
    expect(existsSync(portsFile('one'))).toBe(false);
  });

  test.each([
    ['not JSON', 'nope'],
    ['a port out of range', '[{"groupName":"web","port":70000,"envVars":["PORT"]}]'],
    ['another shape', '{"PORT":4173}'],
  ])('a damaged record gives no ports: %s', (_name, text) => {
    const one = addWorktree('one');
    writeFileSync(portsFile('one'), text);
    expect(readWorktreePorts(one)).toEqual([]);
  });

  test('never sets a variable that changes how a process starts', () => {
    const one = addWorktree('one');
    writeFileSync(
      portsFile('one'),
      JSON.stringify([{ groupName: 'web', port: 4173, envVars: ['PATH', 'NODE_OPTIONS', 'PORT'] }]),
    );
    expect(worktreePortEnv(one)).toEqual({ PORT: '4173' });
  });
});
