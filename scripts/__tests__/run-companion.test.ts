import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPTS = join(import.meta.dir, '..');
const SUPERVISOR = ['sh', join(SCRIPTS, 'run-companion.sh')];
let root: string;
let running: Bun.Subprocess[];

const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');
const lines = (name: string) => read(join(root, name)).split('\n').filter(Boolean);
const log = (suffix = '') => read(join(root, `data/companion.log${suffix}`));

function start(cmd: string[], env: Record<string, string | undefined> = {}) {
  const child = Bun.spawn(cmd, {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      TEST_ROOT: root,
      HOME: join(root, 'home'),
      FUNNY_DATA_DIR: join(root, 'data'),
      NODE_ENV: 'production',
      ...env,
    },
    stdout: 'ignore',
    stderr: 'ignore',
  });
  running.push(child);
  return child;
}

async function until(what: string, done: () => boolean) {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

function executable(name: string, body: string) {
  writeFileSync(join(root, 'bin', name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(root, 'bin', name), 0o755);
}

// A compound command, whose shell stays between the script and the last part.
const RUNS_UNTIL_STOPPED = `cd "$TEST_ROOT" && sh -c '
  trap "echo TERM >> stops; exit 1" TERM
  echo "$$" >> pids; echo up
  while :; do tail -f /dev/null & wait; done'`;

beforeEach(() => {
  running = [];
  root = mkdtempSync(join(tmpdir(), 'funny-companion-'));
  for (const dir of ['bin', 'data', 'home']) mkdirSync(join(root, dir));
  // Waits are noted, not waited for; the eighth holds the loop.
  executable(
    'sleep',
    'echo "$1" >> "$TEST_ROOT/sleeps"\n[ "$(wc -l < "$TEST_ROOT/sleeps")" -lt 8 ] || exec tail -f /dev/null',
  );
});

afterEach(async () => {
  for (const child of running) child.kill('SIGTERM');
  await Promise.all(running.map((child) => child.exited));
  rmSync(root, { recursive: true, force: true });
});

test('runs the command in the home folder, without the NODE_ENV of the runner', async () => {
  start(SUPERVISOR, {
    FUNNY_COMPANION_COMMAND: 'pwd; echo "env ${NODE_ENV-unset}"; tail -f /dev/null',
  });
  await until('the command', () => log().includes('env'));
  expect(log()).toBe(`${join(root, 'home')}\nenv unset\n`);
});

test('a command that fails is started again, with a wait that grows up to 5 minutes', async () => {
  start(SUPERVISOR, { FUNNY_COMPANION_COMMAND: 'echo broken; exit 1' });
  await until('eight waits', () => lines('sleeps').length === 8);
  expect(lines('sleeps')).toEqual(['5', '10', '20', '40', '80', '160', '300', '300']);
  expect(log('.1')).toBe('broken\n');
});

test('what a command leaves running is stopped before it starts again', async () => {
  start(SUPERVISOR, {
    FUNNY_COMPANION_COMMAND: 'tail -f /dev/null & echo $! >> "$TEST_ROOT/left"; exit 1',
  });
  await until('two runs', () => lines('left').length >= 2);
  const left = Number(lines('left')[0]);
  await until('the leftover to end', () => Bun.spawnSync(['kill', '-0', `${left}`]).exitCode !== 0);
});

test('ending the command alone restarts it; stopping the script stops both', async () => {
  const supervisor = start(SUPERVISOR, { FUNNY_COMPANION_COMMAND: RUNS_UNTIL_STOPPED });
  await until('the command', () => log().includes('up'));
  process.kill(Number(lines('pids')[0]), 'SIGTERM');
  await until('the second start', () => lines('pids').length === 2 && log().includes('up'));

  supervisor.kill('SIGTERM');
  expect(await supervisor.exited).toBe(0);
  await until('the command to end', () => lines('stops').length === 2);
  expect(lines('pids')).toHaveLength(2);
});

test('stopping the script while it waits to start again ends it at once', async () => {
  const supervisor = start(SUPERVISOR, { FUNNY_COMPANION_COMMAND: 'exit 1' });
  await until('the held wait', () => lines('sleeps').length === 8);
  supervisor.kill('SIGTERM');
  expect(await supervisor.exited).toBe(0);
});

// As root the start script makes a system user, which a test must not do.
const asUser = test.skipIf(process.getuid?.() === 0);

/** Runs the real start script over a built funny whose runner and supervisor only note their start. */
async function startMachine(env: Record<string, string | undefined>) {
  const built = join(root, 'built');
  mkdirSync(join(built, 'scripts'), { recursive: true });
  mkdirSync(join(built, 'packages/runtime'), { recursive: true });
  copyFileSync(
    join(SCRIPTS, 'start-railway-runner.sh'),
    join(built, 'scripts/start-railway-runner.sh'),
  );
  writeFileSync(
    join(built, 'scripts/run-companion.sh'),
    'echo supervisor >> "$TEST_ROOT/supervisor"; exit 1',
  );
  writeFileSync(
    join(built, 'packages/runtime/package.json'),
    JSON.stringify({ scripts: { start: 'echo runner >> "$TEST_ROOT/runner"' } }),
  );
  // The test is no container: run what tini would run.
  executable('tini', 'shift 2\nexec "$@"');
  const machine = start(['sh', join(built, 'scripts/start-railway-runner.sh')], {
    FUNNY_CHECKOUT_REPO: undefined,
    ...env,
  });
  return machine.exited;
}

asUser('the runner starts beside the companion, even when that one fails', async () => {
  expect(await startMachine({ FUNNY_COMPANION_COMMAND: 'true' })).toBe(0);
  expect(lines('runner')).toEqual(['runner']);
  await until('the supervisor', () => lines('supervisor').length === 1);
});

asUser('without FUNNY_COMPANION_COMMAND only the runner starts', async () => {
  expect(await startMachine({ FUNNY_COMPANION_COMMAND: undefined })).toBe(0);
  expect(lines('runner')).toEqual(['runner']);
  await Bun.sleep(200);
  expect(lines('supervisor')).toEqual([]);
});
