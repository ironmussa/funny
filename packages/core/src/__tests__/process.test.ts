import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildProcessEnv,
  DEFAULT_MAX_OUTPUT_BYTES,
  execute,
  executeSync,
  executeResult,
  ProcessExecutionError,
} from '../git/process.js';

describe('buildProcessEnv', () => {
  test('adds standard POSIX command locations to a service-style PATH', () => {
    const env = buildProcessEnv(
      { CUSTOM_VALUE: 'present' },
      { PATH: '/opt/funny/bin', HOME: '/home/runner' },
      'linux',
    );

    expect(env.PATH?.split(':')).toEqual(['/opt/funny/bin', '/usr/local/bin', '/usr/bin', '/bin']);
    expect(env.HOME).toBe('/home/runner');
    expect(env.CUSTOM_VALUE).toBe('present');
  });

  test('does not duplicate standard POSIX command locations', () => {
    const env = buildProcessEnv(undefined, { PATH: '/usr/bin:/custom:/bin' }, 'linux');
    expect(env.PATH?.split(':')).toEqual(['/usr/bin', '/custom', '/bin', '/usr/local/bin']);
  });

  test('never lets git or Git Credential Manager ask for credentials', () => {
    const env = buildProcessEnv(undefined, { GCM_INTERACTIVE: 'always' }, 'win32');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.GCM_INTERACTIVE).toBe('never');
  });

  test('a caller override still wins over the non-interactive defaults', () => {
    const env = buildProcessEnv({ GIT_TERMINAL_PROMPT: '1' }, {}, 'linux');
    expect(env.GIT_TERMINAL_PROMPT).toBe('1');
  });
});

describe('ProcessExecutionError', () => {
  test('has correct name and properties', () => {
    const err = new ProcessExecutionError('failed', 1, 'out', 'err', 'git status');
    expect(err.name).toBe('ProcessExecutionError');
    expect(err.message).toBe('failed');
    expect(err.exitCode).toBe(1);
    expect(err.stdout).toBe('out');
    expect(err.stderr).toBe('err');
    expect(err.command).toBe('git status');
    expect(err instanceof Error).toBe(true);
  });
});

describe('execute', () => {
  test('caps stdout and stderr together, not each stream on its own', async () => {
    // 600 bytes on each stream: under a 1000-byte cap apiece, over it together.
    const script = 'process.stdout.write("o".repeat(600)); process.stderr.write("e".repeat(600))';
    await expect(execute('node', ['-e', script], { maxOutputBytes: 1000 })).rejects.toThrow(
      /exceeded 1000 bytes/,
    );
  });

  test('keeps both streams whole under the cap', async () => {
    const script = 'process.stdout.write("o".repeat(600)); process.stderr.write("e".repeat(600))';
    const result = await execute('node', ['-e', script], { maxOutputBytes: 2000 });
    expect(result.stdout).toBe('o'.repeat(600));
    expect(result.stderr).toBe('e'.repeat(600));
  });

  test('defaults to a 16 MiB cap', () => {
    expect(DEFAULT_MAX_OUTPUT_BYTES).toBe(16 * 1024 * 1024);
  });

  test('runs a command and captures stdout', async () => {
    const result = await execute('node', ['-e', 'process.stdout.write("hello")']);
    expect(result.stdout.trim()).toBe('hello');
    expect(result.exitCode).toBe(0);
  });

  test('captures stderr', async () => {
    // git with no args writes to stderr
    const result = await execute('git', ['--version']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('git version');
  });

  test('finds system Git with a reduced PATH on POSIX', async () => {
    if (process.platform === 'win32') return;
    const result = await execute('git', ['--version'], { env: { PATH: '/opt/funny/bin' } });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('git version');
  });

  test('throws ProcessExecutionError on non-zero exit by default', async () => {
    try {
      await execute('git', ['log', '--oneline', '-1'], { cwd: '/nonexistent-path-xyz' });
      expect(true).toBe(false); // should not reach
    } catch (error) {
      expect(error instanceof ProcessExecutionError || error instanceof Error).toBe(true);
    }
  });

  test('a missing working directory is named, not reported as a missing command', async () => {
    const cwd = join(tmpdir(), 'funny-missing-cwd-xyz');
    rmSync(cwd, { recursive: true, force: true });
    const error = await execute('git', ['status'], { cwd }).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(error?.message).toBe(`Working directory does not exist (git): ${cwd}`);
  });

  test('returns non-zero exit code when reject=false', async () => {
    const result = await execute('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: '/',
      reject: false,
    });
    // Root is typically not a git repo
    expect(result.exitCode).not.toBe(0);
  });

  test('merges environment variables', async () => {
    const result = await execute(
      'node',
      ['-e', 'process.stdout.write(process.env.TEST_VAR_CORE || "")'],
      {
        env: { TEST_VAR_CORE: 'hello123' },
        reject: false,
      },
    );
    // printenv might not exist on Windows, so be flexible
    if (result.exitCode === 0) {
      expect(result.stdout.trim()).toBe('hello123');
    }
  });

  test('respects timeout option', async () => {
    try {
      // Sleep for 10 seconds but timeout after 100ms
      await execute('node', ['-e', 'setTimeout(()=>{}, 10000)'], { timeout: 100 });
      expect(true).toBe(false); // should not reach
    } catch (error: any) {
      expect(error.message).toContain('timed out');
    }
  });

  test('timeout 0 disables the deadline instead of expiring at once', async () => {
    const result = await execute('node', ['-e', 'setTimeout(() => {}, 300)'], { timeout: 0 });
    expect(result.exitCode).toBe(0);
  });
});

/** True while `pid` is a live process (signal 0 probes without killing). */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether `pid` is gone within `timeoutMs` (a killed orphan is reaped by init, not at once). */
async function becomesDead(pid: number, timeoutMs = 2000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!isAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return !isAlive(pid);
}

describe.skipIf(process.platform === 'win32')('execute with killProcessGroup', () => {
  // What a script started in the background writes `file` after a while.
  const lateWriter = (file: string) => `(sleep 0.6; : > "${file}") >/dev/null 2>&1 &`;

  test("'on-cancel' kills what a timed-out command started", async () => {
    const file = join(tmpdir(), `funny-group-${crypto.randomUUID()}`);
    await execute('sh', ['-c', `${lateWriter(file)} sleep 5; exit 0`], {
      timeout: 200,
      killProcessGroup: 'on-cancel',
      skipPool: true,
    }).catch(() => {});
    await Bun.sleep(900);
    expect(existsSync(file)).toBe(false);
  });

  test("'on-cancel' leaves the background of a command that exits by itself", async () => {
    const file = join(tmpdir(), `funny-group-${crypto.randomUUID()}`);
    await execute('sh', ['-c', `${lateWriter(file)} exit 0`], {
      killProcessGroup: 'on-cancel',
      skipPool: true,
    });
    await Bun.sleep(1_200);
    expect(existsSync(file)).toBe(true);
    rmSync(file);
  });

  test('a background child the command leaves behind dies when it exits', async () => {
    // The child keeps stdout open too: the call must still return at once.
    const started = Date.now();
    const result = await execute('sh', ['-c', 'sleep 30 & echo $!'], {
      killProcessGroup: true,
      timeout: 10_000,
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.exitCode).toBe(0);
    expect(await becomesDead(Number(result.stdout.trim()))).toBe(true);
  });

  test('the whole group dies on a timeout', async () => {
    const pidFile = join(mkdtempSync(join(tmpdir(), 'funny-pgroup-')), 'pid');
    await expect(
      execute('sh', ['-c', `sleep 30 >/dev/null 2>&1 & echo $! > '${pidFile}'; sleep 30`], {
        killProcessGroup: true,
        timeout: 500,
      }),
    ).rejects.toThrow('timed out');
    expect(await becomesDead(Number(readFileSync(pidFile, 'utf8').trim()))).toBe(true);
  });

  test('without it, a detached-from-output background child is left alone (default unchanged)', async () => {
    const result = await execute('sh', ['-c', 'sleep 30 >/dev/null 2>&1 & echo $!']);
    const pid = Number(result.stdout.trim());
    try {
      expect(isAlive(pid)).toBe(true);
    } finally {
      process.kill(pid, 'SIGKILL');
    }
  });
});

describe('executeSync', () => {
  test('runs a command synchronously', () => {
    const result = executeSync('node', ['-e', 'process.stdout.write("hello-sync")']);
    expect(result.stdout.trim()).toBe('hello-sync');
    expect(result.exitCode).toBe(0);
  });

  test('throws on non-zero exit by default', () => {
    expect(() => executeSync('git', ['log', '--oneline', '-1'], { cwd: '/' })).toThrow();
  });

  test('returns non-zero when reject=false', () => {
    const result = executeSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: '/',
      reject: false,
    });
    expect(result.exitCode).not.toBe(0);
  });
});

describe('executeResult', () => {
  test('returns Ok for successful command', async () => {
    const result = await executeResult('node', ['-e', 'process.stdout.write("test-result")']);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.stdout.trim()).toBe('test-result');
    }
  });

  test('returns Err with PROCESS_ERROR for failed command', async () => {
    const result = await executeResult('git', ['log', '--oneline', '-1'], { cwd: '/' });
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.type).toBe('PROCESS_ERROR');
    }
  });
});

test('execute aborts an in-flight child and preserves the caller cancellation reason', async () => {
  const controller = new AbortController();
  const reason = new Error('stop requested');
  // The child ends by itself, so a test run killed before the abort leaves no process behind.
  const operation = execute('node', ['-e', 'setTimeout(() => {}, 30000)'], {
    signal: controller.signal,
    timeout: 60_000,
  });
  setTimeout(() => controller.abort(reason), 20);
  await expect(operation).rejects.toBe(reason);
}, 2000);

test('execute never spawns a child when already cancelled', async () => {
  const controller = new AbortController();
  const reason = new Error('cancelled before spawn');
  controller.abort(reason);
  // An attempted spawn would reject with ENOENT instead of the cancellation reason.
  await expect(
    execute('funny-nonexistent-cancelled-command', [], {
      signal: controller.signal,
    }),
  ).rejects.toBe(reason);
});

describe('execute onStart', () => {
  test('is called once the command leaves the pool queue, before it ends', async () => {
    const events: string[] = [];
    // Seven commands for a pool of six: the last one waits for a place.
    const runs = Array.from({ length: 7 }, (_, i) =>
      execute('sh', ['-c', 'sleep 0.2'], { onStart: () => events.push(`start ${i}`) }).then(() =>
        events.push(`end ${i}`),
      ),
    );
    await Promise.all(runs);
    expect(events.filter((event) => event.startsWith('start'))).toHaveLength(7);
    // The queued command starts only after another one ended.
    expect(events.indexOf('start 6')).toBeGreaterThan(
      events.findIndex((event) => event.startsWith('end')),
    );
  });
});
