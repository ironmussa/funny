import { describe, test, expect, beforeAll, afterAll, afterEach, vi, mock } from 'bun:test';
import {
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
import { errAsync, okAsync } from 'neverthrow';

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
    listRunningJobs: vi.fn<() => Promise<Array<{ pid: number; exitPath: string }>>>(async () => []),
    getJob: vi.fn<(id: string) => Promise<Record<string, unknown> | undefined>>(),
    updateJob: vi.fn<(id: string, patch: Record<string, unknown>) => Promise<boolean>>(),
  },
}))();

// Mock the heavy service deps so importing the manager is cheap; deriveStatus
// itself only touches fs + process.kill, none of these.
mock.module('../../services/agent-runner-control.js', () => ({
  isAgentRunning: () => agentState.running,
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

import {
  cancelJob,
  cancelThreadJobs,
  deriveStatus,
  jobShell,
  jobWrapper,
  startAgentJobs,
  stopAgentJobs,
  stopThreadJob,
} from '../../services/agent-job-manager.js';
import { threadEventBus } from '../../services/thread-event-bus.js';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'funny-job-test-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
afterEach(() => {
  stopAgentJobs();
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
    fakeJobs.listRunningJobs.mockResolvedValue([
      { pid: process.pid, exitPath: join(dir, 'still-running') },
    ]);

    startAgentJobs();
    await flushMicrotasks();
    expect(fakeJobs.listRunningJobs).toHaveBeenCalledTimes(1);

    await advanceTimersByTimeAsync(5_000);
    expect(fakeJobs.listRunningJobs).toHaveBeenCalledTimes(2);
  });
});

describe('job completion during an open turn', () => {
  test('waits for the turn to end, then records the end and wakes the agent (#542)', async () => {
    vi.useFakeTimers();
    const exitPath = join(dir, 'exit-during-turn');
    writeFileSync(exitPath, 'EXIT=0\n');
    const job = {
      id: 'job-1',
      threadId: 'thread-1',
      userId: 'u1',
      command: 'bun test',
      label: 'check test',
      pid: 1,
      logPath: join(dir, 'no-log'),
      exitPath,
      status: 'running',
    };
    fakeJobs.listRunningJobs.mockResolvedValue([job]);
    fakeJobs.updateJob.mockResolvedValue(true);
    agentState.running = true;

    startAgentJobs();
    await flushMicrotasks();
    // The turn is open: the job stays running and nobody is woken.
    expect(fakeJobs.updateJob).not.toHaveBeenCalled();
    expect(startAgentMock).not.toHaveBeenCalled();

    agentState.running = false;
    await advanceTimersByTimeAsync(5_000);
    await flushMicrotasks();
    expect(fakeJobs.updateJob).toHaveBeenCalledWith('job-1', { status: 'exited', exitCode: 0 });
    expect(startAgentMock).toHaveBeenCalledTimes(1);
    expect(startAgentMock.mock.calls[0]?.[0]).toBe('thread-1');
  });

  test("the card shows the job's own output, the agent the whole completion", async () => {
    vi.useFakeTimers();
    const exitPath = join(dir, 'exit-card-output');
    const logPath = join(dir, 'card-output.log');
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
    expect(wake).toContain('Re-check and continue, or conclude.');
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

describe('a job that ends without waking its agent releases the queued follow-ups', () => {
  const settled: string[] = [];
  const onSettled = ({ threadId }: { threadId: string }) => settled.push(threadId);
  beforeAll(() => threadEventBus.on('thread:jobs-settled', onSettled));
  afterAll(() => threadEventBus.off('thread:jobs-settled', onSettled));
  afterEach(() => {
    settled.length = 0;
  });
  const job = { id: 'j1', userId: 'u1', threadId: 't1', pid: null, status: 'running' };

  test('a cancelled job, with the agent idle', async () => {
    fakeJobs.getJob.mockResolvedValue(job);
    fakeJobs.updateJob.mockResolvedValue(true);

    await cancelJob('j1', 'u1');
    expect(settled).toEqual(['t1']);
  });

  test('not while the agent runs: its turn drains the queue when it ends', async () => {
    fakeJobs.getJob.mockResolvedValue(job);
    fakeJobs.updateJob.mockResolvedValue(true);
    agentState.running = true;

    await cancelJob('j1', 'u1');
    expect(settled).toEqual([]);
  });

  test('a job whose wake failed', async () => {
    vi.useFakeTimers();
    const exitPath = join(dir, 'exit-wake-fails');
    writeFileSync(exitPath, 'EXIT=0\n');
    const ended = {
      ...job,
      command: 'sleep 1',
      label: 'x',
      pid: 1,
      logPath: join(dir, 'none'),
      exitPath,
    };
    fakeJobs.listRunningJobs.mockResolvedValue([ended]);
    fakeJobs.updateJob.mockResolvedValue(true);
    startAgentMock.mockImplementationOnce(() => errAsync(internal('no runner')));

    startAgentJobs();
    await flushMicrotasks();
    expect(startAgentMock).toHaveBeenCalledTimes(1);
    expect(settled).toEqual(['t1']);
  });

  test('a job that woke its agent leaves the queue to that turn', async () => {
    vi.useFakeTimers();
    const exitPath = join(dir, 'exit-wake-ok');
    writeFileSync(exitPath, 'EXIT=0\n');
    const ended = {
      ...job,
      command: 'sleep 1',
      label: 'x',
      pid: 1,
      logPath: join(dir, 'none'),
      exitPath,
    };
    fakeJobs.listRunningJobs.mockResolvedValue([ended]);
    fakeJobs.updateJob.mockResolvedValue(true);

    startAgentJobs();
    await flushMicrotasks();
    expect(startAgentMock).toHaveBeenCalledTimes(1);
    expect(settled).toEqual([]);
  });
});

describe('cancelThreadJobs', () => {
  test("cancels the thread's own running commands, no one else's and not its services", async () => {
    const running = [
      { id: 'a', userId: 'u1', threadId: 't1', pid: null, status: 'running' },
      { id: 's', userId: 'u1', threadId: 't1', pid: null, status: 'running', kind: 'service' },
      { id: 'b', userId: 'u1', threadId: 'other', pid: null, status: 'running' },
      { id: 'c', userId: 'u2', threadId: 't1', pid: null, status: 'running' },
    ];
    fakeJobs.listRunningJobs.mockResolvedValue(running as never);
    fakeJobs.getJob.mockImplementation(async (id) => running.find((j) => j.id === id));
    fakeJobs.updateJob.mockResolvedValue(true);

    expect(await cancelThreadJobs('t1', 'u1')).toBe(1);
    expect(fakeJobs.updateJob.mock.calls).toEqual([['a', { status: 'cancelled' }]]);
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
