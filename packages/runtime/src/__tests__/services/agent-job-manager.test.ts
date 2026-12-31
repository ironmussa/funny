import {
  describe,
  test,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  afterEach,
  vi,
  mock,
} from 'bun:test';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { internal, type DomainError } from '@funny/shared/errors';
import { advanceTimersByTimeAsync } from '@funny/test-kit';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

const { fakeJobs, fakeThreads, agentState, startAgentMock } = (() => ({
  agentState: { running: false },
  startAgentMock: vi.fn((..._args: unknown[]) => okAsync<void, DomainError>(undefined)),
  fakeThreads: {
    insertMessage: vi.fn(async () => 'msg-1'),
    insertToolCall: vi.fn(async () => 'tc-1'),
    updateToolCallOutput: vi.fn(async () => undefined),
    getThread: vi.fn(async (id: string) => ({
      id,
      userId: 'u1',
      projectId: '',
      isScratch: true,
      mode: 'local',
    })),
  },
  fakeJobs: {
    listRunningJobs: vi.fn<() => Promise<Array<{ id: string; pid: number }>>>(async () => []),
    getJob: vi.fn<(id: string) => Promise<Record<string, unknown> | undefined>>(),
    updateJob: vi.fn<(id: string, patch: Record<string, unknown>) => Promise<boolean>>(),
  },
}))();

// Mock the heavy service deps so importing the manager is cheap; deriveStatus
// itself only touches fs + process.kill, none of these.
mock.module('../../services/agent-runner-control.js', () => ({
  isAgentRunning: () => agentState.running,
  isAgentStarting: () => false,
  startAgent: startAgentMock,
  stopAgentBackgroundTask: vi.fn(async () => false),
}));
mock.module('../../services/agent-watcher-manager.js', () => ({ createOrReschedule: vi.fn() }));
mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({ jobs: fakeJobs, threads: fakeThreads }),
}));
mock.module('../../services/thread-service/messaging.js', () => ({ sendMessage: vi.fn() }));
mock.module('../../services/ws-broker.js', () => ({ wsBroker: { emitToUser: vi.fn() } }));
mock.module('../../services/shutdown-manager.js', () => ({
  shutdownManager: { register: vi.fn() },
  ShutdownPhase: { SERVICES: 'services' },
}));

const actualSecretFiles = { ...(await import('../../services/agent-startup/secret-files.js')) };
/** The home of these tests' secret files, deleted after each: never one under DATA_DIR. */
const secretsHome = mkdtempSync(join(tmpdir(), 'funny-job-secrets-'));
const secretFilesDirFor = (userId: string, threadId: string) =>
  actualSecretFiles.secretFilesDirFor(userId, threadId, secretsHome);
mock.module('../../services/agent-startup/secret-files.js', () => ({
  ...actualSecretFiles,
  secretFilesDirFor,
}));

import { DATA_DIR } from '../../lib/data-dir.js';
import { DataRequestTimeoutError } from '../../lib/data-request-timeout-error.js';
import { log } from '../../lib/logger.js';
import {
  cancelJob,
  cancelThreadJobs,
  deriveStatus,
  hasPendingWake,
  jobEnv,
  jobShell,
  jobWrapper,
  registerHeldRunPort,
  readJobLog,
  releaseJob,
  settleHeldThread,
  startAgentJobs,
  stopAgentJobs,
  stopThreadJob,
  threadHasHoldingJob,
} from '../../services/agent-job-manager.js';
import { recordJobPid, recordTaskOutputFile } from '../../services/job-files.js';
import { keepJobSecrets, noteRunSecrets } from '../../services/job-secrets.js';
import { noteSessionActive, noteSessionEnded } from '../../services/server-session.js';
import { threadEventBus } from '../../services/thread-event-bus.js';
import {
  claimRewind,
  isPreparingTurn,
  releaseRewind,
} from '../../services/thread-service/rewind-claims.js';
import { worktreeWithPorts } from '../helpers/worktree-ports.js';

let dir: string;
beforeAll(() => {
  // Where the manager keeps its jobs' files: a job's paths are derived, never read from its row.
  dir = join(DATA_DIR, 'jobs');
  mkdirSync(dir, { recursive: true });
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => noteSessionActive());
afterEach(() => {
  stopAgentJobs();
  noteSessionEnded();
  fakeJobs.listRunningJobs.mockReset();
  fakeJobs.listRunningJobs.mockResolvedValue([]);
  fakeJobs.getJob.mockReset();
  fakeJobs.updateJob.mockReset();
  startAgentMock.mockClear();
  agentState.running = false;
  vi.useRealTimers();
});

describe('jobWrapper', () => {
  test('hands bash a Windows path with forward slashes, single-quoted', () => {
    const wrapper = jobWrapper(
      'bun test',
      'C:\\Users\\me\\.funny\\jobs\\j1\\log',
      "C:\\Users\\o'neil\\jobs\\j1\\exit",
      'win32',
    );
    expect(wrapper).toBe(
      "(bun test) > 'C:/Users/me/.funny/jobs/j1/log' 2>&1; " +
        `echo "EXIT=$?" > 'C:/Users/o'\\''neil/jobs/j1/exit'`,
    );
  });

  test('leaves a POSIX path as it is', () => {
    expect(jobWrapper('true', '/home/me/log', '/home/me/exit', 'linux')).toBe(
      `(true) > '/home/me/log' 2>&1; echo "EXIT=$?" > '/home/me/exit'`,
    );
  });

  test('run by bash, writes the log and exit files where the job looks for them', () => {
    const jobDir = join(dir, 'job-real');
    const cwd = join(dir, 'job-cwd');
    mkdirSync(jobDir, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    const logPath = join(jobDir, 'log');
    const exitPath = join(jobDir, 'exit');

    const run = Bun.spawnSync(
      [jobShell(), '-c', jobWrapper('echo hello; exit 3', logPath, exitPath)],
      {
        cwd,
      },
    );

    expect(run.exitCode).toBe(0);
    expect(readFileSync(logPath, 'utf8')).toContain('hello');
    expect(existsSync(exitPath)).toBe(true);
    expect(deriveStatus({ pid: null, exitPath })).toEqual({ status: 'failed', exitCode: 3 });
    // Nothing named after the paths lands in the job's cwd.
    expect(readdirSync(cwd)).toEqual([]);
  });
});

describe('jobEnv', () => {
  test('regression: a command finds the thread secret files where the agent is told to read them', () => {
    // The agent reads a requested secret as "$FUNNY_SECRET_FILES_DIR/<id>"; a
    // command started by the runner had no such variable, and read "/<id>".
    const dir = jobEnv('thread-1', 'user-1', tmpdir()).FUNNY_SECRET_FILES_DIR;
    expect(dir).toBeDefined();
    expect(dir?.endsWith(join('secret-files', 'user-1', 'thread-1'))).toBe(true);
  });

  test('ids that could leave the secret files root leave the variable out', () => {
    // Also when the runner itself inherited one (started from a funny thread).
    const before = process.env.FUNNY_SECRET_FILES_DIR;
    process.env.FUNNY_SECRET_FILES_DIR = '/elsewhere/another-thread';
    try {
      expect(jobEnv('../other', 'user-1', tmpdir()).FUNNY_SECRET_FILES_DIR).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env.FUNNY_SECRET_FILES_DIR;
      else process.env.FUNNY_SECRET_FILES_DIR = before;
    }
  });

  test('regression: names the port of the runner that started the command', () => {
    // A runner started by a command killed the runner it ran on.
    const before = process.env.RUNNER_PORT;
    process.env.RUNNER_PORT = '4123';
    try {
      expect(jobEnv('thread-1', 'user-1', tmpdir()).FUNNY_HOST_RUNNER_PORT).toBe('4123');
    } finally {
      if (before === undefined) delete process.env.RUNNER_PORT;
      else process.env.RUNNER_PORT = before;
    }
  });

  test("carries the ports of the worktree it runs in, never the runner's own", () => {
    const before = process.env.PORT;
    process.env.PORT = '5002';
    const { root, worktree } = worktreeWithPorts([
      { groupName: 'web', port: 4174, envVars: ['PORT'] },
    ]);
    try {
      expect(jobEnv('thread-1', 'user-1', worktree).PORT).toBe('4174');
      expect(jobEnv('thread-1', 'user-1', root).PORT).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
      if (before === undefined) delete process.env.PORT;
      else process.env.PORT = before;
    }
  });

  test('what a check adds wins over an inherited value, never over what funny sets', () => {
    process.env.CHECK_CLOUD_KEY = 'inherited';
    try {
      const extra = { CHECK_CLOUD_KEY: 'delivered', FUNNY_HOST_RUNNER_PORT: '1' };
      const env = jobEnv('thread-1', 'user-1', tmpdir(), extra);
      expect(env.CHECK_CLOUD_KEY).toBe('delivered');
      expect(env.FUNNY_HOST_RUNNER_PORT).not.toBe('1');
    } finally {
      delete process.env.CHECK_CLOUD_KEY;
    }
  });

  test('never carries the runner own secrets', () => {
    const before = process.env.RUNNER_AUTH_SECRET;
    process.env.RUNNER_AUTH_SECRET = 'runner-secret';
    try {
      expect(jobEnv('thread-1', 'user-1', tmpdir()).RUNNER_AUTH_SECRET).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env.RUNNER_AUTH_SECRET;
      else process.env.RUNNER_AUTH_SECRET = before;
    }
  });
});

describe('deriveStatus', () => {
  test('exitfile EXIT=0 → exited', () => {
    const exitPath = join(dir, 'exit-ok');
    writeFileSync(exitPath, 'EXIT=0\n');
    expect(deriveStatus({ pid: 1, exitPath })).toEqual({ status: 'exited', exitCode: 0 });
  });

  test('exitfile EXIT=137 → failed with code', () => {
    const exitPath = join(dir, 'exit-fail');
    writeFileSync(exitPath, 'EXIT=137\n');
    expect(deriveStatus({ pid: 1, exitPath })).toEqual({ status: 'failed', exitCode: 137 });
  });

  test('no exitfile + live pid → running', () => {
    // process.pid is definitely alive.
    expect(deriveStatus({ pid: process.pid, exitPath: join(dir, 'missing') })).toEqual({
      status: 'running',
      exitCode: null,
    });
  });

  test('no exitfile + dead pid → killed (external SIGKILL case)', () => {
    // A pid that is almost certainly not a live process.
    expect(deriveStatus({ pid: 2_147_483_646, exitPath: join(dir, 'missing2') })).toEqual({
      status: 'killed',
      exitCode: null,
    });
  });

  test('no exitfile + null pid → killed', () => {
    expect(deriveStatus({ pid: null, exitPath: join(dir, 'missing3') })).toEqual({
      status: 'killed',
      exitCode: null,
    });
  });
});

describe('job scanner lifecycle', () => {
  test('does not keep polling the repository when there are no running jobs', async () => {
    vi.useFakeTimers();

    startAgentJobs();
    await flushMicrotasks();

    expect(fakeJobs.listRunningJobs).toHaveBeenCalledTimes(1);
    await advanceTimersByTimeAsync(60_000);
    expect(fakeJobs.listRunningJobs).toHaveBeenCalledTimes(1);
  });

  test('continues polling while a job is running', async () => {
    vi.useFakeTimers();
    mkdirSync(join(dir, 'still-running'));
    fakeJobs.listRunningJobs.mockResolvedValue([{ id: 'still-running', pid: process.pid }]);

    startAgentJobs();
    await flushMicrotasks();
    expect(fakeJobs.listRunningJobs).toHaveBeenCalledTimes(1);

    await advanceTimersByTimeAsync(5_000);
    expect(fakeJobs.listRunningJobs).toHaveBeenCalledTimes(2);
  });
});

describe('job scans while the server is away (#819)', () => {
  const timedOut = () =>
    new DataRequestTimeoutError(
      'data:job_list_running',
      'Data request timed out waiting for runner connection (job list)',
    );
  const scanLogs = () => ({
    errors: vi.spyOn(log, 'error').mockImplementation(() => log),
    warnings: vi.spyOn(log, 'warn').mockImplementation(() => log),
  });
  afterEach(() => vi.restoreAllMocks());

  test('a runner started before its server asks nothing, and scans once it is reached', async () => {
    vi.useFakeTimers();
    noteSessionEnded();
    const { errors, warnings } = scanLogs();
    fakeJobs.listRunningJobs.mockRejectedValue(timedOut());

    startAgentJobs();
    await advanceTimersByTimeAsync(300_000);
    expect(fakeJobs.listRunningJobs).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    expect(warnings).not.toHaveBeenCalled();

    fakeJobs.listRunningJobs.mockResolvedValue([]);
    noteSessionActive();
    await flushMicrotasks();
    expect(fakeJobs.listRunningJobs).toHaveBeenCalledTimes(1);
  });

  test('a command that ended during a disconnection is recorded on the reconnection', async () => {
    vi.useFakeTimers();
    mkdirSync(join(dir, 'ended-away'), { recursive: true });
    const job = { id: 'ended-away', threadId: 't-away', userId: 'u1', command: 'true' };
    fakeJobs.listRunningJobs.mockResolvedValue([{ ...job, pid: process.pid }]);
    fakeJobs.updateJob.mockResolvedValue(true);
    recordJobPid('ended-away', process.pid);
    startAgentJobs();
    await flushMicrotasks();
    expect(fakeJobs.updateJob).not.toHaveBeenCalled();

    noteSessionEnded();
    writeFileSync(join(dir, 'ended-away', 'exit'), 'EXIT=0\n');
    await advanceTimersByTimeAsync(300_000);
    expect(fakeJobs.listRunningJobs).toHaveBeenCalledTimes(1);

    noteSessionActive();
    await flushMicrotasks();
    expect(fakeJobs.listRunningJobs).toHaveBeenCalledTimes(2);
    expect(fakeJobs.updateJob).toHaveBeenCalledWith(
      'ended-away',
      expect.objectContaining({ status: 'exited', exitCode: 0 }),
    );
  });

  test('timeouts warn once per outage, never as an error', async () => {
    vi.useFakeTimers();
    const { errors, warnings } = scanLogs();
    fakeJobs.listRunningJobs.mockRejectedValue(timedOut());
    startAgentJobs();
    await advanceTimersByTimeAsync(20_000);
    expect(fakeJobs.listRunningJobs.mock.calls.length).toBeGreaterThan(3);
    expect(warnings).toHaveBeenCalledTimes(1);

    // The server answers again, and is lost a second time.
    fakeJobs.listRunningJobs.mockResolvedValue([]);
    await advanceTimersByTimeAsync(5_000);
    fakeJobs.listRunningJobs.mockRejectedValue(timedOut());
    noteSessionEnded();
    noteSessionActive();
    await advanceTimersByTimeAsync(20_000);
    expect(warnings).toHaveBeenCalledTimes(2);
    expect(errors).not.toHaveBeenCalled();
  });

  test('any other failure is still an error, and tried again', async () => {
    vi.useFakeTimers();
    const { errors } = scanLogs();
    fakeJobs.listRunningJobs.mockRejectedValue(new Error('no such table: jobs'));
    startAgentJobs();
    await flushMicrotasks();
    expect(errors).toHaveBeenCalledWith(
      'Job scan failed',
      expect.objectContaining({ error: 'no such table: jobs' }),
    );
    await advanceTimersByTimeAsync(5_000);
    expect(errors).toHaveBeenCalledTimes(2);
  });

  test('a session that comes back during a scan starts no second one beside it', async () => {
    vi.useFakeTimers();
    const first = Promise.withResolvers<never[]>();
    fakeJobs.listRunningJobs.mockReturnValueOnce(first.promise);
    startAgentJobs();
    noteSessionEnded();
    noteSessionActive();
    await flushMicrotasks();
    expect(fakeJobs.listRunningJobs).toHaveBeenCalledTimes(1);

    first.resolve([]);
    await advanceTimersByTimeAsync(5_000);
    expect(fakeJobs.listRunningJobs).toHaveBeenCalledTimes(2);
  });

  test('a stopped scanner ignores the reconnection', async () => {
    noteSessionEnded();
    startAgentJobs();
    stopAgentJobs();
    noteSessionActive();
    await flushMicrotasks();
    expect(fakeJobs.listRunningJobs).not.toHaveBeenCalled();
  });
});

describe('job completion during an open turn', () => {
  /** A job of thread-1 whose command already ended with exit 0. */
  function endedJob(id: string) {
    mkdirSync(join(dir, id), { recursive: true });
    const exitPath = join(dir, id, 'exit');
    writeFileSync(exitPath, 'EXIT=0\n');
    return {
      id,
      threadId: 'thread-1',
      userId: 'u1',
      command: 'sleep 40',
      label: null,
      pid: 1,
      logPath: join(dir, id, 'log'),
      exitPath,
      status: 'running',
    };
  }

  /** Running rows as the repository keeps them: an updated job is no longer listed. */
  function runningRows(jobs: ReturnType<typeof endedJob>[]) {
    let rows = [...jobs];
    fakeJobs.listRunningJobs.mockImplementation(async () => rows);
    fakeJobs.updateJob.mockImplementation(async (id: string) => {
      const listed = rows.some((job) => job.id === id);
      rows = rows.filter((job) => job.id !== id);
      return listed;
    });
  }

  test('records the end at once, and wakes the agent once its turn ends (#542)', async () => {
    vi.useFakeTimers();
    runningRows([endedJob('job-1')]);
    agentState.running = true;

    startAgentJobs();
    await flushMicrotasks();
    // The turn is open: the command no longer shows as running, nobody is woken yet,
    // and the thread is held for the wake.
    expect(fakeJobs.updateJob).toHaveBeenCalledWith('job-1', { status: 'exited', exitCode: 0 });
    expect(startAgentMock).not.toHaveBeenCalled();
    expect(hasPendingWake('thread-1')).toBe(true);
    expect(await threadHasHoldingJob('thread-1')).toBe(true);

    agentState.running = false;
    await advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(startAgentMock).toHaveBeenCalledTimes(1);
    expect(startAgentMock.mock.calls[0]?.[0]).toBe('thread-1');
    expect(hasPendingWake('thread-1')).toBe(false);
  });

  test('a command that ends during a rewind wakes the agent after it', async () => {
    vi.useFakeTimers();
    runningRows([endedJob('job-rewind')]);
    let preparing = false;
    startAgentMock.mockImplementationOnce(() => {
      preparing = isPreparingTurn('thread-1');
      return okAsync<void, DomainError>(undefined);
    });
    claimRewind('thread-1');
    try {
      startAgentJobs();
      await advanceTimersByTimeAsync(20_000);
      expect(fakeJobs.updateJob).toHaveBeenCalledWith('job-rewind', {
        status: 'exited',
        exitCode: 0,
      });
      expect(startAgentMock).not.toHaveBeenCalled();
    } finally {
      releaseRewind('thread-1');
    }
    await advanceTimersByTimeAsync(5_000);
    expect(startAgentMock).toHaveBeenCalledTimes(1);
    // A rewind asked for while the agent starts is refused.
    expect(preparing).toBe(true);
    expect(isPreparingTurn('thread-1')).toBe(false);
  });

  test('a process idling after its result is no open turn: the end is recorded and the agent woken', async () => {
    vi.useFakeTimers();
    fakeJobs.listRunningJobs.mockResolvedValue([endedJob('job-idle')]);
    fakeJobs.updateJob.mockResolvedValue(true);
    // Codex and Claude keep their process warm after a turn until the idle reaper (10-30 min).
    agentState.running = true;
    registerHeldRunPort({ isTurnOpen: () => false, complete: vi.fn(async () => false) });
    try {
      startAgentJobs();
      await flushMicrotasks();
      expect(fakeJobs.updateJob).toHaveBeenCalledWith('job-idle', {
        status: 'exited',
        exitCode: 0,
      });
      expect(startAgentMock).toHaveBeenCalledTimes(1);
      expect(startAgentMock.mock.calls[0]?.[0]).toBe('thread-1');
    } finally {
      registerHeldRunPort(null);
    }
  });

  test('an open turn (no result yet) holds the wake, not the end (#542)', async () => {
    vi.useFakeTimers();
    runningRows([endedJob('job-open-turn')]);
    agentState.running = true;
    const port = { turnOpen: true };
    registerHeldRunPort({ isTurnOpen: () => port.turnOpen, complete: vi.fn(async () => false) });
    try {
      startAgentJobs();
      await flushMicrotasks();
      expect(fakeJobs.updateJob).toHaveBeenCalledWith('job-open-turn', {
        status: 'exited',
        exitCode: 0,
      });
      expect(startAgentMock).not.toHaveBeenCalled();

      port.turnOpen = false; // the result arrived; the process stays warm
      await advanceTimersByTimeAsync(5_000);
      await flushMicrotasks();
      expect(startAgentMock).toHaveBeenCalledTimes(1);
    } finally {
      registerHeldRunPort(null);
    }
  });

  // Regression: an agent relaunched a command four times in one long turn, and
  // every finished attempt showed as running until that turn ended.
  test('commands that ended during one turn wake the agent once, with every completion', async () => {
    vi.useFakeTimers();
    runningRows([endedJob('job-a'), endedJob('job-b')]);
    agentState.running = true;

    startAgentJobs();
    await flushMicrotasks();
    expect(fakeJobs.updateJob).toHaveBeenCalledTimes(2);
    expect(startAgentMock).not.toHaveBeenCalled();

    agentState.running = false;
    await advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(startAgentMock).toHaveBeenCalledTimes(1);
    const prompt = String(startAgentMock.mock.calls[0]?.[1]);
    expect(prompt.match(/Command job-[ab] finished successfully/g)).toHaveLength(2);
  });

  test("the thread's Stop drops the wakes waiting for its turn", async () => {
    vi.useFakeTimers();
    runningRows([endedJob('job-stopped')]);
    agentState.running = true;

    startAgentJobs();
    await flushMicrotasks();
    expect(hasPendingWake('thread-1')).toBe(true);

    await cancelThreadJobs('thread-1', 'u1');
    agentState.running = false;
    await advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(hasPendingWake('thread-1')).toBe(false);
    expect(startAgentMock).not.toHaveBeenCalled();
  });

  describe('the secrets a command can read', () => {
    const FILE_VALUE = 'file-value-0123456789';
    const RUN_VALUE = 'run-value-0123456789';
    const filesDir = () => secretFilesDirFor('u1', 'thread-1');
    const deliver = () => {
      mkdirSync(filesDir(), { recursive: true });
      writeFileSync(join(filesDir(), 'r1'), FILE_VALUE);
      writeFileSync(join(filesDir(), 'r1.name'), 'API_TOKEN');
      noteRunSecrets('thread-1', [{ name: 'DB_URL', value: RUN_VALUE }]);
    };
    afterEach(() => {
      noteRunSecrets('thread-1', []);
      rmSync(secretsHome, { recursive: true, force: true });
    });

    test('are not in the output stored, shown or sent, also once the file expired', async () => {
      vi.useFakeTimers();
      const job = endedJob('job-secret');
      deliver();
      keepJobSecrets(job);
      // The sweep removed the file and a later start had other secrets.
      rmSync(filesDir(), { recursive: true });
      noteRunSecrets('thread-1', []);
      // The cut of the tail falls inside the value.
      writeFileSync(
        join(dir, 'job-secret', 'log'),
        `${FILE_VALUE}${'x'.repeat(15_990)}\n${RUN_VALUE}\n`,
      );
      runningRows([job]);
      fakeThreads.updateToolCallOutput.mockClear();

      startAgentJobs();
      await flushMicrotasks();

      const sent = JSON.stringify([
        fakeThreads.updateToolCallOutput.mock.calls,
        startAgentMock.mock.calls,
      ]);
      expect(sent).toContain('[secret:DB_URL]');
      expect(sent).not.toContain(RUN_VALUE);
      expect(sent).not.toContain(FILE_VALUE.slice(-10));
      expect(existsSync(join(dir, 'job-secret', 'secrets'))).toBe(false);
    });

    test('are not in the log the user reads', async () => {
      const job = endedJob('job-read');
      deliver();
      writeFileSync(join(dir, 'job-read', 'log'), `token ${FILE_VALUE}\n`);
      fakeJobs.getJob.mockResolvedValue(job);
      expect((await readJobLog('job-read', 'u1'))?.output).toBe('token [secret:API_TOKEN]\n');
      // Reading an ended command's log keeps nothing of the thread's files.
      expect(existsSync(join(dir, 'job-read', 'secrets'))).toBe(false);
    });

    test('stay out of the log once it ended and its secrets are forgotten', async () => {
      vi.useFakeTimers();
      const ended = endedJob('job-ended');
      const cancelled = { ...endedJob('job-cancelled'), pid: null };
      deliver();
      const raw = `é ${FILE_VALUE} then ${RUN_VALUE}\n`;
      for (const { id } of [ended, cancelled]) writeFileSync(join(dir, id, 'log'), raw);
      runningRows([ended]);
      startAgentJobs();
      await flushMicrotasks();
      fakeJobs.getJob.mockResolvedValue(cancelled);
      fakeJobs.updateJob.mockResolvedValue(true);
      await cancelJob(cancelled.id, 'u1');
      // Its processes print a little more before they end.
      appendFileSync(join(dir, cancelled.id, 'log'), `${RUN_VALUE}\n`);
      await advanceTimersByTimeAsync(1_000);

      rmSync(filesDir(), { recursive: true });
      noteRunSecrets('thread-1', []);
      for (const job of [ended, cancelled]) {
        fakeJobs.getJob.mockResolvedValue({ ...job, status: 'exited' });
        const chunk = await readJobLog(job.id, 'u1');
        expect(chunk?.output).toContain('é [secret:API_TOKEN]');
        expect(chunk?.output).not.toContain('value-0123456789');
        // No offset a reader has moved.
        expect(readFileSync(join(dir, job.id, 'log')).length).toBe(chunk?.size ?? 0);
        expect(chunk?.size).toBeGreaterThanOrEqual(Buffer.byteLength(raw));
      }
    });
  });

  test("the card shows the job's own output, the agent the whole completion", async () => {
    vi.useFakeTimers();
    mkdirSync(join(dir, 'job-2'));
    const exitPath = join(dir, 'job-2', 'exit');
    const logPath = join(dir, 'job-2', 'log');
    writeFileSync(exitPath, 'EXIT=0\n');
    writeFileSync(logPath, 'build PASSED (exit 0, 1.0s)\n');
    const job = {
      id: 'job-2',
      threadId: 'thread-1',
      userId: 'u1',
      command: 'bun build',
      label: 'check build',
      pid: 1,
      logPath,
      exitPath,
      status: 'running',
    };
    fakeJobs.listRunningJobs.mockResolvedValue([job]);
    fakeJobs.updateJob.mockResolvedValue(true);
    fakeThreads.updateToolCallOutput.mockClear();
    startAgentMock.mockClear();
    agentState.running = false;

    startAgentJobs();
    await advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();

    expect(fakeThreads.updateToolCallOutput).toHaveBeenCalledWith(
      'tc-1',
      'build PASSED (exit 0, 1.0s)',
    );
    const wake = JSON.stringify(startAgentMock.mock.calls[0]);
    expect(wake).toContain('Last output:');
    // The notice keeps the agent on its task: "or conclude" alone read as a stop (#619).
    expect(wake).toContain('not a message from the user');
    expect(wake).toContain('continue with your task; conclude only once the task is done');
  });
});

describe('a runner restart while a command holds its thread', () => {
  test("a command whose process is gone wakes the thread's agent as killed", async () => {
    vi.useFakeTimers();
    // No exit marker and no such process: it died with the runner.
    const lost = {
      id: 'job-lost',
      threadId: 'thread-held',
      userId: 'u1',
      command: 'bun test',
      label: 'tests',
      pid: 2 ** 22 + 12345,
      logPath: join(dir, 'no-log-lost'),
      exitPath: join(dir, 'no-exit-lost'),
      status: 'running',
    };
    fakeJobs.listRunningJobs.mockResolvedValueOnce([lost]);
    fakeJobs.updateJob.mockResolvedValue(true);

    // The first scan of a started runner.
    startAgentJobs();
    await flushMicrotasks();

    expect(fakeJobs.updateJob).toHaveBeenCalledWith('job-lost', {
      status: 'killed',
      exitCode: null,
    });
    expect(startAgentMock).toHaveBeenCalledTimes(1);
    expect(startAgentMock.mock.calls[0]?.[0]).toBe('thread-held');
    expect(String(startAgentMock.mock.calls[0]?.[1])).toContain('was killed');
  });
});

describe('a running job reports to its agent', () => {
  /** A job whose process is alive (this one), with its log and no exit file. */
  function runningJob(name: string, record?: Record<string, unknown>) {
    const jobDir = join(dir, name);
    mkdirSync(jobDir, { recursive: true });
    const logPath = join(jobDir, 'log');
    writeFileSync(logPath, '');
    if (record) writeFileSync(join(jobDir, 'check-in.json'), JSON.stringify(record));
    return {
      id: name,
      threadId: 'thread-1',
      userId: 'u1',
      command: 'sd apply b.yaml',
      cwd: null,
      label: 'activate',
      pid: process.pid,
      logPath,
      exitPath: join(jobDir, 'exit'),
      status: 'running',
      exitCode: null,
      startedAt: new Date().toISOString(),
    };
  }
  const wakes = () => startAgentMock.mock.calls.map((call) => String(call[1]));
  const MINUTE = 60_000;

  test('a job that prints nothing wakes the agent once for that silence, and no more by default', async () => {
    vi.useFakeTimers();
    const job = runningJob('silent');
    fakeJobs.listRunningJobs.mockResolvedValue([job]);

    startAgentJobs();
    await advanceTimersByTimeAsync(4 * MINUTE);
    expect(startAgentMock).not.toHaveBeenCalled();

    await advanceTimersByTimeAsync(MINUTE + 10_000);
    expect(wakes()).toHaveLength(1);
    expect(wakes()[0]).toContain('is still running');
    expect(wakes()[0]).toContain('It has printed nothing for 5 min.');
    expect(wakes()[0]).toContain(`funny_stop_command (commandId ${job.id})`);
    // The job is still running: nothing marks it as ended.
    expect(fakeJobs.updateJob).not.toHaveBeenCalled();

    // The same silence is not reported twice, and nothing is scheduled unless asked for.
    await advanceTimersByTimeAsync(60 * MINUTE);
    expect(wakes()).toHaveLength(1);
  });

  test('a job that keeps printing wakes nobody: the thread shows its output', async () => {
    vi.useFakeTimers();
    const job = runningJob('chatty');
    fakeJobs.listRunningJobs.mockResolvedValue([job]);

    startAgentJobs();
    for (let step = 1; step <= 20; step++) {
      writeFileSync(job.logPath, 'step\n'.repeat(step));
      await advanceTimersByTimeAsync(3 * MINUTE);
    }
    expect(startAgentMock).not.toHaveBeenCalled();
  });

  test('a schedule the agent asked for reports at its delay, then twice as long', async () => {
    vi.useFakeTimers();
    const job = runningJob('scheduled', {
      policy: { firstMinutes: 5, quietMinutes: 0 },
      reports: 0,
      reportedBytes: 0,
    });
    fakeJobs.listRunningJobs.mockResolvedValue([job]);

    startAgentJobs();
    await advanceTimersByTimeAsync(5 * MINUTE + 10_000);
    expect(wakes()).toHaveLength(1);
    expect(wakes()[0]).toContain('This is a scheduled report.');

    await advanceTimersByTimeAsync(9 * MINUTE);
    expect(wakes()).toHaveLength(1);
    await advanceTimersByTimeAsync(MINUTE + 10_000);
    expect(wakes()).toHaveLength(2);
  });

  test("output that matches the agent's expression wakes it at once, with only the new output", async () => {
    vi.useFakeTimers();
    const job = runningJob('pattern', {
      policy: { firstMinutes: 30, quietMinutes: 0, pattern: 'backoff|error' },
      reports: 0,
      reportedBytes: 0,
    });
    fakeJobs.listRunningJobs.mockResolvedValue([job]);
    fakeThreads.updateToolCallOutput.mockClear();

    startAgentJobs();
    writeFileSync(job.logPath, 'creating cluster\n');
    await advanceTimersByTimeAsync(2 * MINUTE);
    expect(startAgentMock).not.toHaveBeenCalled();

    writeFileSync(job.logPath, 'creating cluster\nrestore pod: BackOff (attempt 3)\n');
    await advanceTimersByTimeAsync(10_000);
    expect(wakes()).toHaveLength(1);
    expect(wakes()[0]).toContain('matches /backoff|error/');
    expect(wakes()[0]).toContain('restore pod: BackOff (attempt 3)');
    // The thread shows the same output on a card of the running job.
    expect(fakeThreads.updateToolCallOutput).toHaveBeenCalledWith(
      'tc-1',
      'creating cluster\nrestore pod: BackOff (attempt 3)',
    );

    // What was reported is not reported again.
    writeFileSync(
      job.logPath,
      'creating cluster\nrestore pod: BackOff (attempt 3)\nrestore pod: running\n',
    );
    await advanceTimersByTimeAsync(5 * MINUTE);
    expect(wakes()).toHaveLength(1);
  });

  test('a report due during a rewind waits for it', async () => {
    vi.useFakeTimers();
    fakeJobs.listRunningJobs.mockResolvedValue([runningJob('rewound')]);
    claimRewind('thread-1');
    try {
      startAgentJobs();
      await advanceTimersByTimeAsync(6 * MINUTE);
      expect(startAgentMock).not.toHaveBeenCalled();
    } finally {
      releaseRewind('thread-1');
    }
    await advanceTimersByTimeAsync(10_000);
    expect(wakes()).toHaveLength(1);
  });

  test('never during a turn, and the wait counts from the end of that turn', async () => {
    vi.useFakeTimers();
    const job = runningJob('busy');
    fakeJobs.listRunningJobs.mockResolvedValue([job]);
    agentState.running = true;

    startAgentJobs();
    await advanceTimersByTimeAsync(20 * MINUTE);
    expect(startAgentMock).not.toHaveBeenCalled();

    agentState.running = false;
    await advanceTimersByTimeAsync(4 * MINUTE);
    expect(startAgentMock).not.toHaveBeenCalled();
    await advanceTimersByTimeAsync(MINUTE + 10_000);
    expect(wakes()).toHaveLength(1);
  });

  test('a job that reports only its end (a background check) is silent while it runs', async () => {
    vi.useFakeTimers();
    const job = runningJob('end-only', { policy: null, reports: 0, reportedBytes: 0 });
    fakeJobs.listRunningJobs.mockResolvedValue([job]);

    startAgentJobs();
    await advanceTimersByTimeAsync(60 * MINUTE);
    expect(startAgentMock).not.toHaveBeenCalled();
  });

  test('a restarted runner does not repeat the reports a job already sent', async () => {
    vi.useFakeTimers();
    const job = runningJob('restarted', {
      policy: { firstMinutes: 5, quietMinutes: 0 },
      reports: 12,
      reportedBytes: 0,
    });
    fakeJobs.listRunningJobs.mockResolvedValue([job]);

    startAgentJobs();
    await advanceTimersByTimeAsync(60 * MINUTE);
    expect(startAgentMock).not.toHaveBeenCalled();
  });
});

describe('a job row this runner did not write', () => {
  /** Every path and the pid chosen by whoever wrote the row, as a sandbox could. */
  function foreignJob(id: string) {
    const secret = join(dir, '..', 'id_ed25519');
    writeFileSync(secret, 'PRIVATE KEY\nEXIT=0\n');
    return {
      id,
      threadId: 'thread-1',
      userId: 'u1',
      command: 'true',
      label: null,
      pid: process.pid,
      logPath: secret,
      exitPath: secret,
      status: 'running',
    };
  }

  test('its paths are not read: neither the exit code nor the output', async () => {
    vi.useFakeTimers();
    const job = foreignJob('foreign');
    fakeJobs.listRunningJobs.mockResolvedValueOnce([job]);
    fakeJobs.updateJob.mockResolvedValue(true);
    fakeThreads.updateToolCallOutput.mockClear();

    startAgentJobs();
    await flushMicrotasks();

    expect(fakeJobs.updateJob).toHaveBeenCalledWith('foreign', {
      status: 'killed',
      exitCode: null,
    });
    expect(fakeThreads.updateToolCallOutput).toHaveBeenCalledWith('tc-1', '(no output captured)');
    expect(JSON.stringify(startAgentMock.mock.calls)).not.toContain('PRIVATE KEY');
  });

  test('its log is empty, a path in its id included', async () => {
    for (const id of ['foreign', '../../etc', '..']) {
      fakeJobs.getJob.mockResolvedValue(foreignJob(id));
      expect(await readJobLog(id, 'u1')).toMatchObject({ output: '', size: 0 });
    }
  });

  test('an agent task reads the file recorded here, not the one in its row', async () => {
    const task = { ...foreignJob('task-1'), kind: 'agent_task', pid: null };
    fakeJobs.getJob.mockResolvedValue(task);
    expect((await readJobLog('task-1', 'u1'))?.output).toBe('');

    const output = join(dir, '..', 'b1.output');
    writeFileSync(output, 'suite passed\n');
    recordTaskOutputFile('task-1', output);
    expect((await readJobLog('task-1', 'u1'))?.output).toBe('suite passed\n');
  });

  test('cancelling it signals no process', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    fakeJobs.getJob.mockResolvedValue(foreignJob('foreign'));
    fakeJobs.updateJob.mockResolvedValue(true);
    expect(await cancelJob('foreign', 'u1')).toBe('cancelled');
    expect(kill).not.toHaveBeenCalled();
    kill.mockRestore();
  });

  test('cancelling a job started here signals the recorded process, whatever its row says', async () => {
    const signals: unknown[][] = [];
    const kill = vi.spyOn(process, 'kill').mockImplementation((...args) => {
      signals.push(args);
      return true;
    });
    mkdirSync(join(dir, 'mine'));
    recordJobPid('mine', 777_777);
    fakeJobs.getJob.mockResolvedValue(foreignJob('mine'));
    fakeJobs.updateJob.mockResolvedValue(true);

    await cancelJob('mine', 'u1');
    expect(signals).toContainEqual([-777_777, 'SIGTERM']);

    // Ended since: the pid may belong to another process by now.
    signals.length = 0;
    writeFileSync(join(dir, 'mine', 'exit'), 'EXIT=0\n');
    await cancelJob('mine', 'u1');
    expect(signals).toEqual([]);
    kill.mockRestore();
  });
});

describe('stopThreadJob', () => {
  test("refuses a job of another thread, even the same user's", async () => {
    fakeJobs.getJob.mockResolvedValue({
      id: 'j1',
      userId: 'u1',
      threadId: 'other-thread',
      pid: null,
      status: 'running',
    });

    expect(await stopThreadJob('j1', 't1', 'u1')).toBeNull();
    expect(fakeJobs.updateJob).not.toHaveBeenCalled();
  });

  test('stops a job the thread started', async () => {
    fakeJobs.getJob.mockResolvedValue({
      id: 'j1',
      userId: 'u1',
      threadId: 't1',
      pid: null,
      status: 'running',
    });
    fakeJobs.updateJob.mockResolvedValue(true);

    expect(await stopThreadJob('j1', 't1', 'u1')).toBe('cancelled');
  });
});

describe('cancelJob', () => {
  const job = (status: string) => ({ id: 'j1', userId: 'u1', threadId: 't1', pid: null, status });

  test('cancels a running job', async () => {
    fakeJobs.getJob.mockResolvedValue(job('running'));
    fakeJobs.updateJob.mockResolvedValue(true);

    expect(await cancelJob('j1', 'u1')).toBe('cancelled');
    expect(fakeJobs.updateJob).toHaveBeenCalledWith('j1', { status: 'cancelled' });
  });

  test('leaves a finished job as it ended, and says how it ended', async () => {
    fakeJobs.getJob.mockResolvedValue(job('exited'));

    expect(await cancelJob('j1', 'u1')).toBe('exited');
    expect(fakeJobs.updateJob).not.toHaveBeenCalled();
  });

  test('reports a job that finished while it was being cancelled', async () => {
    fakeJobs.getJob.mockResolvedValueOnce(job('running')).mockResolvedValueOnce(job('failed'));
    fakeJobs.updateJob.mockResolvedValue(false); // the store refused running → cancelled

    expect(await cancelJob('j1', 'u1')).toBe('failed');
  });

  test('answers null for a job the caller does not have', async () => {
    fakeJobs.getJob.mockResolvedValue({ ...job('running'), userId: 'someone-else' });
    expect(await cancelJob('j1', 'u1')).toBeNull();
  });
});

describe('a command that stops holding its thread', () => {
  const drained: string[] = [];
  const onSettled = ({ threadId }: { threadId: string }) => drained.push(threadId);
  /** The runner's side: whether a turn is open, and the end of the held run. */
  const port = {
    turnOpen: false,
    /** False: the thread had already ended (it was not `running`). */
    wasRunning: true,
    complete: vi.fn(async (_threadId: string) => port.wasRunning),
  };
  beforeAll(() => threadEventBus.on('thread:jobs-settled', onSettled));
  afterAll(() => threadEventBus.off('thread:jobs-settled', onSettled));
  beforeEach(() => {
    registerHeldRunPort({ isTurnOpen: () => port.turnOpen, complete: port.complete });
  });
  afterEach(() => {
    registerHeldRunPort(null);
    drained.length = 0;
    port.turnOpen = false;
    port.wasRunning = true;
    port.complete.mockClear();
  });
  const job = { id: 'j1', userId: 'u1', threadId: 't1', pid: null, status: 'running' };
  const endedJob = (name: string) => {
    const exitPath = join(dir, name, 'exit');
    mkdirSync(join(dir, name));
    writeFileSync(exitPath, 'EXIT=0\n');
    const logPath = join(dir, name, 'log');
    return { ...job, id: name, command: 'sleep 1', label: 'x', pid: 1, logPath, exitPath };
  };

  test('the only command cancelled, with no turn open: the held thread ends', async () => {
    fakeJobs.getJob.mockResolvedValue(job);
    fakeJobs.updateJob.mockResolvedValue(true);

    await cancelJob('j1', 'u1');

    expect(port.complete).toHaveBeenCalledWith('t1');
    // Its end (`agent:completed`) drains the queue: no second drain.
    expect(drained).toEqual([]);
  });

  test('one of two commands cancelled: the other still holds the thread', async () => {
    fakeJobs.getJob.mockResolvedValue(job);
    fakeJobs.updateJob.mockResolvedValue(true);
    fakeJobs.listRunningJobs.mockResolvedValue([{ ...job, id: 'j2' }] as never);

    await cancelJob('j1', 'u1');

    expect(port.complete).not.toHaveBeenCalled();
    expect(drained).toEqual([]);
  });

  test('cancelled while a turn is open: that turn decides how the thread ends', async () => {
    fakeJobs.getJob.mockResolvedValue(job);
    fakeJobs.updateJob.mockResolvedValue(true);
    port.turnOpen = true;

    await cancelJob('j1', 'u1');

    expect(port.complete).not.toHaveBeenCalled();
    expect(drained).toEqual([]);
  });

  test('a warm agent process that already delivered its result is not an open turn', async () => {
    fakeJobs.getJob.mockResolvedValue(job);
    fakeJobs.updateJob.mockResolvedValue(true);
    agentState.running = true; // the process idles after its turn

    await cancelJob('j1', 'u1');

    expect(port.complete).toHaveBeenCalledWith('t1');
  });

  test('a thread that had already ended only has its queue drained', async () => {
    fakeJobs.getJob.mockResolvedValue(job);
    fakeJobs.updateJob.mockResolvedValue(true);
    port.wasRunning = false;

    await cancelJob('j1', 'u1');

    expect(drained).toEqual(['t1']);
  });

  test('released to a service: the thread ends and the command keeps running', async () => {
    fakeJobs.getJob.mockResolvedValue({ ...job, pid: 1 });
    fakeJobs.updateJob.mockResolvedValue(true);

    expect((await releaseJob('j1', 'u1'))?.kind).toBe('service');

    expect(fakeJobs.updateJob.mock.calls).toEqual([['j1', { kind: 'service' }]]);
    expect(port.complete).toHaveBeenCalledWith('t1');
  });

  test("refuses to release another user's job and a job that has ended", async () => {
    fakeJobs.getJob.mockResolvedValue({ ...job, userId: 'u2' });
    expect(await releaseJob('j1', 'u1')).toBeNull();
    fakeJobs.getJob.mockResolvedValue({ ...job, status: 'exited' });
    expect(await releaseJob('j1', 'u1')).toBeNull();
    expect(fakeJobs.updateJob).not.toHaveBeenCalled();
    expect(port.complete).not.toHaveBeenCalled();
  });

  test('a command whose end could not start the agent: the thread ends', async () => {
    vi.useFakeTimers();
    fakeJobs.listRunningJobs.mockResolvedValueOnce([endedJob('exit-wake-fails')]);
    fakeJobs.updateJob.mockResolvedValue(true);
    startAgentMock.mockImplementationOnce(() => errAsync(internal('no runner')));

    startAgentJobs();
    await flushMicrotasks();
    await flushMicrotasks();

    expect(startAgentMock).toHaveBeenCalledTimes(1);
    expect(port.complete).toHaveBeenCalledWith('t1');
  });

  test('a command that woke its agent leaves the thread to that turn', async () => {
    vi.useFakeTimers();
    fakeJobs.listRunningJobs.mockResolvedValueOnce([endedJob('exit-wake-ok')]);
    fakeJobs.updateJob.mockResolvedValue(true);

    startAgentJobs();
    await flushMicrotasks();

    expect(startAgentMock).toHaveBeenCalledTimes(1);
    expect(port.complete).not.toHaveBeenCalled();
    expect(drained).toEqual([]);
  });

  test('from the end of the command to the start of its agent, nothing ends the thread', async () => {
    vi.useFakeTimers();
    fakeJobs.listRunningJobs.mockResolvedValueOnce([endedJob('exit-wake-slow')]);
    fakeJobs.updateJob.mockResolvedValue(true);
    let started!: () => void;
    startAgentMock.mockImplementationOnce(() =>
      ResultAsync.fromSafePromise(new Promise<void>((resolve) => (started = resolve))),
    );

    startAgentJobs();
    await flushMicrotasks();
    expect(startAgentMock).toHaveBeenCalledTimes(1);

    // Another command of the thread is cancelled while the agent is starting.
    await settleHeldThread('t1', 'command-gone');
    expect(port.complete).not.toHaveBeenCalled();

    started();
    await flushMicrotasks();
    expect(port.complete).not.toHaveBeenCalled();
  });

  test('two commands cancelled at once end the thread once', async () => {
    await Promise.all([
      settleHeldThread('t1', 'command-gone'),
      settleHeldThread('t1', 'command-gone'),
    ]);

    expect(port.complete).toHaveBeenCalledTimes(1);
  });
});

describe('cancelThreadJobs', () => {
  const running = [
    { id: 'a', userId: 'u1', threadId: 't1', pid: null, status: 'running' },
    { id: 's', userId: 'u1', threadId: 't1', pid: null, status: 'running', kind: 'service' },
    { id: 'b', userId: 'u1', threadId: 'other', pid: null, status: 'running' },
    { id: 'c', userId: 'u2', threadId: 't1', pid: null, status: 'running' },
  ];

  test("cancels the thread's own running commands, no one else's and not its services", async () => {
    fakeJobs.listRunningJobs.mockResolvedValue(running as never);
    fakeJobs.getJob.mockImplementation(async (id) => running.find((j) => j.id === id));
    fakeJobs.updateJob.mockResolvedValue(true);

    expect(await cancelThreadJobs('t1', 'u1')).toBe(1);
    expect(fakeJobs.updateJob.mock.calls).toEqual([['a', { status: 'cancelled' }]]);
  });

  test("the thread's Stop ends it as stopped: the cancel only drains the queue", async () => {
    const drained: string[] = [];
    const onSettled = ({ threadId }: { threadId: string }) => drained.push(threadId);
    threadEventBus.on('thread:jobs-settled', onSettled);
    const complete = vi.fn(async () => true);
    registerHeldRunPort({ isTurnOpen: () => false, complete });
    try {
      fakeJobs.listRunningJobs.mockResolvedValue(running as never);
      fakeJobs.getJob.mockImplementation(async (id) => running.find((j) => j.id === id));
      fakeJobs.updateJob.mockResolvedValue(true);

      await cancelThreadJobs('t1', 'u1');

      expect(complete).not.toHaveBeenCalled();
      expect(drained).toEqual(['t1']);
    } finally {
      registerHeldRunPort(null);
      threadEventBus.off('thread:jobs-settled', onSettled);
    }
  });
});

/** Stand-in for vitest's `vi.runAllTicks()`: let pending promise callbacks run. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('agent task jobs in the scanner', () => {
  const agentTask = {
    id: 'at-1',
    threadId: 'thread-1',
    userId: 'u1',
    command: 'bun test',
    label: 'Run the suite',
    pid: null,
    logPath: '',
    exitPath: '',
    kind: 'agent_task',
    status: 'running',
  };

  test('one whose agent no longer runs is killed, without a card or a wake', async () => {
    fakeJobs.listRunningJobs.mockResolvedValue([agentTask] as never);
    fakeJobs.updateJob.mockResolvedValue(true);
    agentState.running = false;
    fakeThreads.insertToolCall.mockClear();

    startAgentJobs();
    await flushMicrotasks();

    expect(fakeJobs.updateJob).toHaveBeenCalledWith('at-1', { status: 'killed' });
    expect(fakeThreads.insertToolCall).not.toHaveBeenCalled();
    expect(startAgentMock).not.toHaveBeenCalled();
  });

  test('one whose agent runs is left to the agent', async () => {
    fakeJobs.listRunningJobs.mockResolvedValue([agentTask] as never);
    agentState.running = true;

    startAgentJobs();
    await flushMicrotasks();

    expect(fakeJobs.updateJob).not.toHaveBeenCalled();
  });

  test('neither holds its thread for the Stop button', async () => {
    fakeJobs.listRunningJobs.mockResolvedValue([agentTask] as never);
    expect(await cancelThreadJobs('thread-1', 'u1')).toBe(0);
  });

  test('cancelling one marks it cancelled without signalling a process', async () => {
    fakeJobs.getJob.mockResolvedValue(agentTask);
    fakeJobs.updateJob.mockResolvedValue(true);
    const kill = vi.spyOn(process, 'kill');

    expect(await cancelJob('at-1', 'u1')).toBe('cancelled');
    expect(fakeJobs.updateJob).toHaveBeenCalledWith('at-1', { status: 'cancelled' });
    expect(kill).not.toHaveBeenCalled();
    kill.mockRestore();
  });
});
