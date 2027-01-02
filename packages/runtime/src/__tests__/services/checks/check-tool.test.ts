import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { commandQueues } from '@funny/core/ports';
import type { FunnyProjectConfig } from '@funny/shared';
import { checkInputKey } from '@funny/shared/checks';
import { parseTestProgress } from '@funny/shared/test-progress';
import { err, ok } from 'neverthrow';

const { getThread, getProject, emitToUser, spawnJob, whenJobEnds, jobEnds, assets } = (() => {
  const jobEnds = new Map<string, () => void>();
  return {
    getThread: vi.fn(),
    getProject: vi.fn(),
    emitToUser: vi.fn(),
    spawnJob: vi.fn(),
    jobEnds,
    whenJobEnds: vi.fn(
      (jobId: string) => new Promise<void>((resolve) => jobEnds.set(jobId, resolve)),
    ),
    assets: { dir: '' },
  };
})();

mock.module('../../../services/service-registry.js', () => ({
  getServices: () => ({ threads: { getThread }, projects: { getProject } }),
}));
mock.module('../../../services/ws-broker.js', () => ({ wsBroker: { emitToUser } }));
mock.module('../../../services/agent-job-manager.js', () => ({
  spawnJob,
  whenJobEnds,
  threadHasHoldingJob: unmockedExport,
  jobWrapper: unmockedExport,
  jobShell: unmockedExport,
  deriveStatus: unmockedExport,
  cancelJob: unmockedExport,
  cancelThreadJobs: unmockedExport,
  stopThreadJob: unmockedExport,
  readJobLog: unmockedExport,
  startAgentJobs: unmockedExport,
  stopAgentJobs: unmockedExport,
}));
mock.module('../../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const loadSecrets = vi.fn();
mock.module('../../../services/agent-startup/project-secrets.js', () => ({
  loadProjectSecrets: loadSecrets,
  composeAgentEnv: unmockedExport,
  redactDeep: unmockedExport,
}));
const actualThreadContext = { ...(await import('../../../services/thread-context.js')) };
mock.module('../../../services/thread-context.js', () => ({
  ...actualThreadContext,
  tmpAssetsPathFor: () => assets.dir,
}));

import type { AgentToolResult } from '../../../services/agent-mcp-http.js';
import { checkToolDefinition } from '../../../services/checks/check-tool.js';
import { unmockedExport } from '../../helpers/unmocked-export.js';

const THREAD = 'thread-1';
const USER = 'user-1';
let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'funny-check-tool-project-'));
  assets.dir = mkdtempSync(join(tmpdir(), 'funny-check-tool-assets-'));
  getThread.mockResolvedValue({ id: THREAD, userId: USER, projectId: 'p1', mode: 'local' });
  getProject.mockResolvedValue({ id: 'p1', path: project });
  spawnJob.mockResolvedValue({ id: 'job-1' });
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(assets.dir, { recursive: true, force: true });
  vi.clearAllMocks();
});

const run = (args: Record<string, unknown>) =>
  checkToolDefinition(THREAD, USER).run(args, { signal: new AbortController().signal });

/** A package.json whose test script prints `output` and exits with `code`. */
function testScript(output: string, code = 0): void {
  const file = join(project, 'out.txt');
  writeFileSync(file, output);
  writeFileSync(
    join(project, 'package.json'),
    // npm runs scripts under cmd.exe on Windows.
    JSON.stringify({
      scripts: {
        test:
          process.platform === 'win32'
            ? `type out.txt & exit ${code}`
            : `cat out.txt; exit ${code}`,
      },
    }),
  );
}

const textOf = (result: AgentToolResult) =>
  result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');

const statusIn = (path: string) => JSON.parse(readFileSync(path, 'utf8')).status;

const progressPathOf = (result: AgentToolResult) => /progressPath: (\S+)/.exec(textOf(result))![1];

describe('funny_run_checks', () => {
  test('runs the detected command in the thread cwd and answers with a summary', async () => {
    testScript(
      ' ❯ src/a.test.ts (2 tests | 1 failed)\n FAIL  src/a.test.ts > breaks\nError: nope\n ❯ src/a.test.ts:4:1\n      Tests  1 failed | 1 passed (2)',
      1,
    );
    const result = await run({ kind: 'test' });
    const body = textOf(result);
    expect(body).toContain('test FAILED (exit 1');
    expect(body).toContain('$ npm run test');
    expect(body).toContain('✗ src/a.test.ts:4 breaks — Error: nope');
    expect(body).not.toContain('Tests  1 failed'); // the raw log stays out

    const path = progressPathOf(result);
    expect(path.startsWith(join(assets.dir, 'checks'))).toBe(true);
    const progress = parseTestProgress(readFileSync(path, 'utf8'));
    expect(progress.ok && progress.value.status).toBe('failed');
  });

  test('announces the run to the thread with the key of its input', async () => {
    testScript('      Tests  1 passed (1)');
    const result = await run({ kind: 'test', scope: [] });
    expect(emitToUser).toHaveBeenCalledWith(USER, {
      type: 'agent:check_run',
      threadId: THREAD,
      data: expect.objectContaining({
        kind: 'test',
        path: progressPathOf(result),
        inputKey: checkInputKey({ kind: 'test' }),
      }),
    });
  });

  test('the progress file is there, all steps queued, when the run is announced', async () => {
    testScript('      Tests  1 passed (1)');
    let atAnnounce = '';
    emitToUser.mockImplementationOnce((_user, event) => {
      atAnnounce = readFileSync(event.data.path, 'utf8');
    });
    await run({ kind: 'test' });
    const progress = parseTestProgress(atAnnounce);
    expect(progress.ok && progress.value.status).toBe('running');
    expect(progress.ok && progress.value.suites.map((suite) => suite.status)).toEqual(['queued']);
  });

  test('a background job that ends before it takes the run over leaves it failed', async () => {
    testScript('      Tests  1 passed (1)');
    const path = progressPathOf(await run({ kind: 'test', background: true }));
    expect(statusIn(path)).toBe('running');
    await new Promise((r) => setTimeout(r, 20));
    jobEnds.get('job-1')!();
    await new Promise((r) => setTimeout(r, 20));
    expect(statusIn(path)).toBe('failed');
  });

  test('a project with nothing to run says what it looked for', async () => {
    writeFileSync(join(project, 'package.json'), '{}');
    const result = await run({ kind: 'lint' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Pass "command"');
    expect(emitToUser).not.toHaveBeenCalled();
  });

  test('an exact command runs as given', async () => {
    // echo, not printf: the command runs under cmd.exe on Windows.
    const result = await run({ kind: 'lint', command: 'echo All checks passed' });
    expect(textOf(result)).toMatch(/^lint PASSED/);
  });

  test('background runs start a job that runs the plan and wake with its summary', async () => {
    testScript('      Tests  1 passed (1)');
    const result = await run({ kind: 'test', background: true });
    expect(textOf(result)).toContain('job job-1');
    const [{ command, cwd, threadId, userId }] = spawnJob.mock.calls[0];
    expect({ cwd, threadId, userId }).toEqual({ cwd: project, threadId: THREAD, userId: USER });
    const spec = /'([^']+\.plan\.json)'/.exec(command)![1];
    expect(existsSync(spec)).toBe(true);
    expect(JSON.parse(readFileSync(spec, 'utf8'))).toMatchObject({
      plan: { kind: 'test', steps: [{ command: 'npm run test' }] },
      progressPath: progressPathOf(result),
    });
  });

  test.skipIf(process.platform === 'win32')(
    'the plan is not written where another user could replace it',
    async () => {
      testScript('      Tests  1 passed (1)');
      const result = await run({ kind: 'test', background: true });
      const [{ command }] = spawnJob.mock.calls[0];
      const spec = /'([^']+\.plan\.json)'/.exec(command)![1];
      expect(spec.startsWith(assets.dir)).toBe(false);
      expect(statSync(spec).mode & 0o777).toBe(0o600);
      expect(result.isError).toBeUndefined();
    },
  );

  test.skipIf(process.platform === 'win32')(
    'a folder every user can write to is refused, and no check starts',
    async () => {
      testScript('      Tests  1 passed (1)');
      chmodSync(assets.dir, 0o777);
      const result = await run({ kind: 'test', background: true });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('every user of this computer can write to it');
      expect(spawnJob).not.toHaveBeenCalled();
      expect(readdirSync(assets.dir)).toEqual([]);
    },
  );

  test('the cwd comes from the thread, never from the arguments', async () => {
    testScript('      Tests  1 passed (1)');
    await run({ kind: 'test', cwd: '/etc' });
    expect(getThread).toHaveBeenCalledWith(THREAD);
  });

  describe.skipIf(process.platform === 'win32')('declared secrets', () => {
    const declare = (secrets?: string[]) =>
      writeFileSync(
        join(project, '.funny.json'),
        JSON.stringify({
          checks: {
            test: { command: 'echo "cloud=$CLOUD_KEY other=${OTHER_KEY:-none}"; exit 1', secrets },
          },
        }),
      );
    beforeEach(() => {
      loadSecrets.mockResolvedValue(
        ok([
          { name: 'CLOUD_KEY', value: 'cloud-value-1' },
          { name: 'OTHER_KEY', value: 'other-value-1' },
        ]),
      );
    });

    test('the command gets the ones it names and no other, and its output does not show them', async () => {
      declare(['CLOUD_KEY']);
      const result = await run({ kind: 'test' });
      expect(textOf(result)).toContain('cloud=[secret:CLOUD_KEY] other=none');
      expect(readFileSync(progressPathOf(result), 'utf8')).not.toContain('cloud-value-1');
    });

    test('a check that names none does not ask for them', async () => {
      declare();
      expect(textOf(await run({ kind: 'test' }))).toContain('cloud= other=none');
      expect(loadSecrets).not.toHaveBeenCalled();
    });

    test('a missing one, or a failure to read them, is told and the check runs', async () => {
      declare(['CLOUD_KEY', 'GONE_KEY']);
      expect(textOf(await run({ kind: 'test' }))).toContain('ran without GONE_KEY');
      loadSecrets.mockResolvedValue(err('server unreachable'));
      expect(textOf(await run({ kind: 'test' }))).toContain(
        'ran without CLOUD_KEY, GONE_KEY. server unreachable',
      );
    });

    test('verify gives each part only what that part names', async () => {
      const print = 'echo "cloud=$CLOUD_KEY other=$OTHER_KEY"; exit 1';
      writeFileSync(
        join(project, '.funny.json'),
        JSON.stringify({
          checks: {
            lint: { command: print, secrets: ['OTHER_KEY'] },
            test: { command: print, secrets: ['CLOUD_KEY'] },
          },
        }),
      );
      const progress = readFileSync(progressPathOf(await run({ kind: 'verify' })), 'utf8');
      expect(progress).toContain('cloud= other=[secret:OTHER_KEY]');
      expect(progress).toContain('cloud=[secret:CLOUD_KEY] other=');
      expect(progress).not.toContain('cloud=[secret:CLOUD_KEY] other=[');
    });

    test('a read-only thread gets none, and is told', async () => {
      declare(['CLOUD_KEY']);
      getThread.mockResolvedValue({ id: THREAD, userId: USER, projectId: 'p1', readOnly: 1 });
      const answer = textOf(await run({ kind: 'test' }));
      expect(answer).toContain('cloud= other=none');
      expect(answer).toContain('ran without CLOUD_KEY: this thread gets no project secrets');
      expect(loadSecrets).not.toHaveBeenCalled();
    });

    test('a background check gets them in its environment, never in the plan file', async () => {
      declare(['CLOUD_KEY']);
      await run({ kind: 'test', background: true });
      const { env, command } = spawnJob.mock.calls[0][0];
      expect(env).toEqual({ CLOUD_KEY: 'cloud-value-1' });
      const plan = readFileSync(/'([^']+\.plan\.json)'/.exec(command)![1], 'utf8');
      expect(plan).toContain('CLOUD_KEY');
      expect(plan).not.toContain('cloud-value-1');
      jobEnds.get('job-1')!();
    });
  });

  describe('checks queue (worktree-setup-queue)', () => {
    const fillChecksQueue = async () => [
      await commandQueues.acquire({ project, queue: 'checks', limit: 2 }),
      await commandQueues.acquire({ project, queue: 'checks', limit: 2 }),
    ];
    const tick = () => new Promise((r) => setTimeout(r, 20));

    test('a third synchronous check waits until a place frees', async () => {
      testScript('      Tests  1 passed (1)');
      const held = await fillChecksQueue();
      let done = false;
      const running = run({ kind: 'test' }).then((r) => {
        done = true;
        return r;
      });
      await tick();
      expect(done).toBe(false);
      for (const release of held) release();
      const result = await running;
      expect(textOf(result)).toContain("for a place in the project's checks queue");
      expect(commandQueues.snapshot(project)).toEqual([]);
    });

    test('a declared command with `queue: false` runs while the queue is full', async () => {
      writeFileSync(
        join(project, '.funny.json'),
        JSON.stringify({ checks: { test: { command: 'echo done', queue: false } } }),
      );
      const held = await fillChecksQueue();
      expect(textOf(await run({ kind: 'test' }))).toContain('test PASSED');
      const background = await run({ kind: 'test', background: true });
      expect(textOf(background)).toContain('Started test in the background');
      expect(commandQueues.snapshot(project)).toEqual([
        { queue: 'checks', holders: 2, waiting: 0 },
      ]);
      for (const release of held) release();
      jobEnds.get('job-1')!();
    });

    test('a check cancelled in the queue does not leave its file running', async () => {
      testScript('      Tests  1 passed (1)');
      const held = await fillChecksQueue();
      const controller = new AbortController();
      const running = checkToolDefinition(THREAD, USER).run(
        { kind: 'test' },
        { signal: controller.signal },
      );
      await tick();
      const { path } = emitToUser.mock.calls[0][1].data;
      expect(statusIn(path)).toBe('running');
      controller.abort();
      expect(textOf(await running)).toContain('was cancelled');
      expect(statusIn(path)).toBe('failed');
      for (const release of held) release();
    });

    test('a queued background check starts its job once a place frees, and holds it until the job ends', async () => {
      testScript('      Tests  1 passed (1)');
      const held = await fillChecksQueue();
      const result = await run({ kind: 'test', background: true });
      expect(textOf(result)).toContain('1st in queue');
      expect(spawnJob).not.toHaveBeenCalled();
      held[0]();
      await tick();
      expect(spawnJob).toHaveBeenCalledTimes(1);
      expect(commandQueues.snapshot(project)).toEqual([
        { queue: 'checks', holders: 2, waiting: 0 },
      ]);
      jobEnds.get('job-1')!();
      await tick();
      expect(commandQueues.snapshot(project)).toEqual([
        { queue: 'checks', holders: 1, waiting: 0 },
      ]);
      held[1]();
    });
  });
});

// The scripts are sh, which a Windows runner does not have.
describe.skipIf(process.platform === 'win32')('a project in a language funny does not know', () => {
  /** Prints test events only when told that somebody reads them. */
  const script = [
    '[ -n "$FUNNY_TEST_EVENTS" ] || { echo quiet; exit 0; }',
    `event() { printf '##funny-test %s\\n' "$1"; }`,
    `event '{"e":"events-only"}'`,
    `event '{"e":"run","files":1}'`,
    `event '{"e":"file","file":"parse.x"}'`,
    `event '{"e":"test","file":"parse.x","name":"numbers","state":"passed","ms":3}'`,
    `event '{"e":"test","file":"parse.x","name":"dates","state":"failed","ms":5,"error":{"message":"expected 1","line":9}}'`,
    `event '{"e":"file-end","file":"parse.x","ms":8}'`,
    'exit 1',
  ].join('\n');

  const files = (config: FunnyProjectConfig | null) => {
    writeFileSync(join(project, 't.sh'), script);
    if (config) writeFileSync(join(project, '.funny.json'), JSON.stringify(config));
  };

  test('its declared test command reports totals and failures', async () => {
    files({ checks: { test: 'sh t.sh' } });
    const result = await run({ kind: 'test' });
    const body = textOf(result);
    expect(body).toContain('$ sh t.sh');
    expect(body).toContain('Tests: 1 passed, 1 failed, 0 skipped');
    expect(body).toContain('✗ parse.x:9 dates — expected 1');
    expect(body).not.toContain('Note:');
    const progress = parseTestProgress(readFileSync(progressPathOf(result), 'utf8'));
    expect(progress.ok && progress.value.suites[0]).toMatchObject({ filesTotal: 1, filesDone: 1 });
  });

  test('an undeclared command is only called unrecognised when it reported nothing', async () => {
    files(null);
    const reported = textOf(await run({ kind: 'test', command: 'sh t.sh' }));
    expect(reported).toContain('1 passed, 1 failed');
    expect(reported).not.toContain('not a recognised check');
    const silent = textOf(await run({ kind: 'test', command: 'echo hi' }));
    expect(silent).toContain('not a recognised check');
  });

  test('only a test run is told to print events', async () => {
    files({ checks: { build: 'sh t.sh' } });
    // As when these tests run under funny_run_checks: the runner's own env has it.
    const inherited = process.env.FUNNY_TEST_EVENTS;
    process.env.FUNNY_TEST_EVENTS = '1';
    try {
      expect(textOf(await run({ kind: 'build' }))).toContain('build PASSED');
    } finally {
      if (inherited === undefined) delete process.env.FUNNY_TEST_EVENTS;
      else process.env.FUNNY_TEST_EVENTS = inherited;
    }
  });
});
