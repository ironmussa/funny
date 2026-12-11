/**
 * The two spawn backends of process.ts must behave alike: `bun test` only
 * reaches the Bun one through `#spawn`, so the Node one (what Node, vitest and
 * scriptc builds use) is checked here against the same cases.
 */
import { ProcessExecutionError } from '../git/process-spawn.js';
import * as bunBackend from '../git/spawn-bun.js';
import * as nodeBackend from '../git/spawn-node.js';

const backends = [
  ['bun', bunBackend],
  ['node', nodeBackend],
] as const;

describe.each(backends)('%s spawn backend', (_name, backend) => {
  const run = backend.spawnCommand;
  const runSync = backend.spawnCommandSync;

  test('captures stdout and stderr', async () => {
    const result = await run('sh', ['-c', 'echo out; echo err >&2'], {});
    expect(result).toEqual({ stdout: 'out\n', stderr: 'err\n', exitCode: 0 });
  });

  test('writes stdin', async () => {
    const result = await run('cat', [], { stdin: 'hello' });
    expect(result.stdout).toBe('hello');
  });

  test('throws ProcessExecutionError on a non-zero exit', async () => {
    const error = await run('sh', ['-c', 'echo bad >&2; exit 3'], {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProcessExecutionError);
    expect((error as ProcessExecutionError).exitCode).toBe(3);
    expect((error as ProcessExecutionError).message).toBe('bad');
  });

  test('returns the exit code when reject is false', async () => {
    const result = await run('sh', ['-c', 'exit 2'], { reject: false });
    expect(result.exitCode).toBe(2);
  });

  test('passes env overrides', async () => {
    const result = await run('sh', ['-c', 'echo $FUNNY_SPAWN_PROBE'], {
      env: { FUNNY_SPAWN_PROBE: 'yes' },
    });
    expect(result.stdout).toBe('yes\n');
  });

  test('streams stderr to onStderr', async () => {
    const chunks: string[] = [];
    await run('sh', ['-c', 'echo progress >&2'], { onStderr: (text) => chunks.push(text) });
    expect(chunks.join('')).toBe('progress\n');
  });

  test('rejects output over the cap', async () => {
    const error = await run('sh', ['-c', 'head -c 4096 /dev/zero'], { maxOutputBytes: 1024 }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('exceeded 1024 bytes');
  });

  test('times out', async () => {
    const error = await run('sleep', ['5'], { timeout: 100 }).catch((e: unknown) => e);
    expect((error as Error).message).toContain('timed out after 100ms');
  });

  test('runs synchronously', () => {
    expect(runSync('sh', ['-c', 'echo sync'], {})).toEqual({
      stdout: 'sync\n',
      stderr: '',
      exitCode: 0,
    });
    expect(() => runSync('sh', ['-c', 'exit 1'], {})).toThrow(ProcessExecutionError);
  });
});
