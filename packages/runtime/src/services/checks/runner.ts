/**
 * @domain subdomain: Agent Checks
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: CheckToolchain
 *
 * Runs a `CheckPlan` and follows it: each step's output goes, line by line,
 * through the shared parsers into a test-progress or task-progress run, which
 * is rewritten to `progressPath` as it advances (atomically, throttled) unless
 * the command writes that file itself (funny's own runners). The file always
 * ends in `passed` or `failed`, including when the run is cancelled or times
 * out: the process group is signalled and the run finalised as failed.
 *
 * It logs nothing itself: the background job's process (`run-cli.ts`) prints
 * only the summary, and callers log the result.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { worktreePortEnv } from '@funny/core/ports';
import { runAsync, sleep } from '@funny/shared/async';
import {
  cleanLine,
  createOutputParser,
  createStepParser,
  isEventLine,
  suiteFields,
} from '@funny/shared/checks';
import {
  openProgressFile,
  pumpLines,
  type ThrottledJsonFile,
} from '@funny/shared/checks/progress-file';
import { buildChildEnv } from '@funny/shared/lib/child-env';
import {
  createSecretRedactor,
  type SecretRedactor,
  type SecretValue,
} from '@funny/shared/project-secrets';
import {
  parseTaskProgress,
  TASK_ISSUE_LIMIT,
  TASK_PROGRESS_VERSION,
  type TaskProgress,
} from '@funny/shared/task-progress';
import {
  parseTestProgress,
  TEST_PROGRESS_VERSION,
  type TestProgress,
} from '@funny/shared/test-progress';

import { HOST_RUNNER_PORT_VAR, runnerPort } from '../../lib/host-runner-port.js';
import { claimRun, releaseRun } from './run-owner.js';
import type { CheckPlan, CheckStep } from './toolchain.js';
import { killWindowsTree } from './windows-tree.js';

// `import.meta.dir` is Bun's; tests run under Node-compatible vitest.
const here = import.meta.dir ?? dirname(fileURLToPath(import.meta.url));

/** The reporter `--reporter=` hands to a project's vitest; copied next to the bundle. */
export const VITEST_REPORTER = join(here, 'vitest-progress-reporter.mjs');

/** The reporter `--test-reporter=` hands to a project's `node --test`; copied there too. */
const NODE_TEST_REPORTER = join(here, 'node-test-progress-reporter.mjs');

const KILL_GRACE_MS = 3_000;
/**
 * How long a stopped run waits for its step to wind down. On Windows the tree
 * is ended by a PowerShell sweep (windows-tree.ts) that can take several
 * seconds on a busy machine, and the step only ends once the whole tree has
 * closed its output: returning sooner left processes running in the checkout.
 */
const STOP_WAIT_MS = process.platform === 'win32' ? 15_000 : KILL_GRACE_MS + 500;
/** Output lines kept per step for the summary tail. */
const TAIL_LINES = 30;

export type CheckProgress =
  | { kind: 'test'; progress: TestProgress }
  | { kind: 'task'; progress: TaskProgress };

export interface CheckRunResult {
  exitCode: number;
  durationMs: number;
  /** How the run ended when it did not end on its own. */
  stopped?: 'cancelled' | 'timeout';
  progress: CheckProgress;
  /** The output said something funny reads: test events, counts or issues. */
  understood: boolean;
  /** Last output lines of the step that failed (or the last step). */
  tail: string[];
}

export interface RunCheckOptions {
  progressPath: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** The project secrets the steps name: each in the environment of its own steps, and taken out of what is shown. */
  secrets?: readonly SecretValue[];
  /** Clock, for tests. */
  now?: () => number;
}

/** The command with funny's vitest reporter added next to the default one. */
export function withVitestReporter(command: string): string {
  const flags = `--reporter=default --reporter=${VITEST_REPORTER}`;
  return /\s--\s/.test(command) || /^(npm|pnpm|yarn|bun) run /.test(command)
    ? `${command}${/\s--(\s|$)/.test(command) ? '' : ' --'} ${flags}`
    : `${command} ${flags}`;
}

interface NodeTestEnv {
  NODE_OPTIONS: string;
  /** The part of NODE_OPTIONS funny added, for the reporter to take out. */
  FUNNY_NODE_TEST_OPTIONS: string;
}

/**
 * The env that adds funny's reporter to a `node --test` (`command` is what
 * runs, a script's body included). Through NODE_OPTIONS, since node reads no
 * option after the files a script already names; the reporter takes the added
 * options out again (FUNNY_NODE_TEST_OPTIONS names them), so no process a test
 * starts gets them. Node wants a destination per reporter once there are two:
 * the project's own reporter, or the readable default, stays on stdout.
 */
export function nodeTestEnv(command: string, nodeOptions = ''): NodeTestEnv {
  const given = `${nodeOptions} ${command}`;
  const count = (flag: string) =>
    given.match(new RegExp(`(?:^|\\s)["']?${flag}(?=[=\\s])`, 'g'))?.length ?? 0;
  const own = count('--test-reporter');
  const toStdout = '--test-reporter-destination=stdout';
  const added = [
    // A URL has no spaces to quote, and is what node imports on Windows.
    `--test-reporter=${pathToFileURL(NODE_TEST_REPORTER).href}`,
    toStdout,
    ...(own === 0 ? ['--test-reporter=spec', toStdout] : []),
    ...(own > count('--test-reporter-destination') ? [toStdout] : []),
  ].join(' ');
  return {
    NODE_OPTIONS: nodeOptions ? `${nodeOptions} ${added}` : added,
    FUNNY_NODE_TEST_OPTIONS: added,
  };
}

interface StepOutcome {
  exitCode: number;
  tail: string[];
}

/**
 * Variables that tell a test runner an agent is reading its output. bun test
 * then prints only the failures, and vitest (through std-env's agent check)
 * drops its per-file lines, so the widget could not list the tests that ran.
 * The agent never reads this output (it gets the summary), so they go. Only
 * pure markers: nothing an agent's sandbox relies on.
 */
const AGENT_MARKERS = [
  'AGENT',
  'AI_AGENT',
  'CLAUDECODE',
  'CLAUDE_CODE',
  'GEMINI_CLI',
  'OPENCODE',
  'CURSOR_AGENT',
  'AUGMENT_AGENT',
  'ANTIGRAVITY_AGENT',
];

/**
 * Tells a test command that it may print test events (`TEST_EVENT_PREFIX`), so
 * a script stays quiet in a terminal or in CI. A public name: projects read it.
 */
const TEST_EVENTS_VAR = 'FUNNY_TEST_EVENTS';

/** The env a check step runs with: CI, no colors, no agent markers. */
export function checkEnv(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const child = buildChildEnv({ ...env, CI: env.CI ?? '1', FORCE_COLOR: '0' });
  // Set here when the runner runs the check itself; a background check is a
  // job, which already carries it.
  child[HOST_RUNNER_PORT_VAR] ??= String(runnerPort());
  for (const name of AGENT_MARKERS) delete child[name];
  // Only the step's own env says it: a runner started inside a test run inherits it.
  if (!env[TEST_EVENTS_VAR]) delete child[TEST_EVENTS_VAR];
  return child;
}

/** Kills the process group (the shell and everything it started). */
function killGroup(child: ChildProcess, signal: NodeJS.Signals, startedAt: number): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    // cmd.exe does not pass a signal on to what it started: end the whole tree.
    if (process.platform === 'win32') killWindowsTree(child, startedAt);
    else process.kill(-child.pid, signal);
  } catch {
    // Already gone.
  }
}

/** Runs one step through `bash -c` (`cmd /c` on Windows), handing each output line to `onLine`. */
async function runStep(
  command: string,
  cwd: string,
  env: Record<string, string | undefined>,
  signal: AbortSignal,
  onLine: (line: string) => void,
  redact: (text: string) => string,
): Promise<StepOutcome> {
  // cmd.exe does not read the backslash-escaped quotes Node writes for other
  // programs: hand it the command verbatim, as `spawn(command, { shell: true })` does.
  const isWindows = process.platform === 'win32';
  const startedAt = Date.now();
  const child = spawn(
    isWindows ? 'cmd' : 'bash',
    isWindows ? ['/d', '/s', '/c', `"${command}"`] : ['-c', command],
    {
      cwd,
      windowsVerbatimArguments: isWindows,
      env: checkEnv({ ...worktreePortEnv(cwd), ...env }),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    },
  );
  const tail: string[] = [];
  const read = (raw: string) => {
    const line = redact(raw);
    onLine(line);
    // The tail reaches the card and the agent's summary as text: no color escapes.
    const clean = cleanLine(line);
    if (!isEventLine(line) && clean.trim()) tail.push(clean);
    if (tail.length > TAIL_LINES) tail.shift();
  };
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => {
    killGroup(child, 'SIGTERM', startedAt);
    killTimer = setTimeout(() => killGroup(child, 'SIGKILL', startedAt), KILL_GRACE_MS);
  };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const exited = new Promise<number>((resolve) => {
      child.on('error', (error) => {
        read(`failed to start: ${error.message}`);
        resolve(127);
      });
      child.on('close', (code, sig) => resolve(code ?? (sig ? 128 : 1)));
    });
    const [exitCode] = await Promise.all([
      exited,
      pumpLines(child.stdout!, read),
      pumpLines(child.stderr!, read),
    ]);
    return { exitCode, tail };
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (killTimer) clearTimeout(killTimer);
  }
}

/** The run's in-memory progress, written to the file unless the command writes it. */
/** A run whose steps have not started. */
function queuedProgress(plan: CheckPlan, startedAt: number): CheckProgress {
  const head = { status: 'running' as const, startedAt, updatedAt: startedAt };
  if (plan.progress === 'test') {
    const suites = plan.steps.map((step) => ({
      name: step.name,
      related: false,
      status: 'queued' as const,
      passed: 0,
      failed: 0,
      skipped: 0,
      running: [],
      slow: [],
      failures: [],
      files: [],
    }));
    return { kind: 'test', progress: { version: TEST_PROGRESS_VERSION, ...head, suites } };
  }
  const steps = plan.steps.map((step) => ({
    id: step.command,
    name: step.name,
    status: 'queued' as const,
    errors: 0,
    warnings: 0,
    tail: [],
  }));
  return {
    kind: 'task',
    progress: { version: TASK_PROGRESS_VERSION, title: plan.kind, ...head, steps, issues: [] },
  };
}

function writeProgress(path: string, progress: CheckProgress['progress']): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(progress));
  renameSync(tmp, path);
}

/**
 * Writes a run's progress file with every step queued, owned by this process.
 * Call it before the run is announced: a card reads the file at once, and gives
 * up on one that stays missing while the run waits in the checks queue. A run
 * that then never starts must be ended with `abandonRun`.
 */
export function openQueuedRun(plan: CheckPlan, progressPath: string): void {
  // Before the file says `running`, as in `runCheck`.
  claimRun(progressPath);
  writeProgress(progressPath, queuedProgress(plan, Date.now()).progress);
}

class RunProgress {
  /** Set by `close`: a step still winding down must not touch the run. */
  private closed = false;
  understood = false;
  readonly file: ThrottledJsonFile<TestProgress | TaskProgress> | null;
  private readonly test: TestProgress | null;
  private readonly task: TaskProgress | null;

  constructor(plan: CheckPlan, path: string, now: () => number) {
    const queued = queuedProgress(plan, now());
    this.test = queued.kind === 'test' ? queued.progress : null;
    this.task = queued.kind === 'task' ? queued.progress : null;
    const value = (this.test ?? this.task)!;
    this.file = plan.progressEnv
      ? null
      : openProgressFile<TestProgress | TaskProgress>(path, () => value, { now });
  }

  /** Feeds a step's output into its suite or step; returns the line handler. */
  follow(index: number, now: () => number): (line: string) => void {
    if (this.test) {
      const suite = this.test.suites[index];
      Object.assign(suite, { status: 'running', startedAt: now() });
      const parse = createOutputParser(now);
      return (line) => {
        if (this.closed) return;
        const counts = parse(line);
        this.understood ||=
          counts.fromEvents ||
          counts.summarized ||
          counts.passed + counts.failed + counts.skipped > 0;
        Object.assign(suite, suiteFields(counts));
        this.file?.changed();
      };
    }
    const task = this.task!;
    const step = task.steps[index];
    Object.assign(step, { status: 'running', startedAt: now() });
    const parse = createStepParser(step.name);
    return (line) => {
      if (this.closed) return;
      const { report, issues } = parse(line);
      this.understood ||= issues.length > 0 || report.errors + report.warnings > 0;
      const { errors, warnings, unitsDone, unitsTotal, current, files, lines, rules } = report;
      Object.assign(step, {
        errors,
        warnings,
        unitsDone,
        unitsTotal,
        current,
        files,
        lines,
        rules,
      });
      if (issues.length) {
        task.issues = [...task.issues, ...issues]
          .sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'))
          .slice(0, TASK_ISSUE_LIMIT);
      }
      this.file?.changed();
    };
  }

  finishStep(index: number, outcome: StepOutcome, durationMs: number): void {
    if (this.closed) return;
    const status = outcome.exitCode === 0 ? 'passed' : 'failed';
    if (this.test) {
      Object.assign(this.test.suites[index], { status, durationMs, running: [] });
    } else {
      const step = this.task!.steps[index];
      const tail = status === 'failed' && step.errors === 0 ? outcome.tail.slice(-8) : [];
      Object.assign(step, { status, durationMs, tail });
    }
    this.file?.changed();
  }

  /** Marks the run finished; writes it now when this runner owns the file. */
  close(failed: boolean, now: number): CheckProgress {
    this.closed = true;
    const value = (this.test ?? this.task)!;
    Object.assign(value, { status: failed ? 'failed' : 'passed', finishedAt: now, updatedAt: now });
    this.file?.flush();
    return this.test
      ? { kind: 'test', progress: this.test }
      : { kind: 'task', progress: this.task! };
  }
}

function readIfPresent(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/**
 * The progress file a self-reporting command wrote, if it is valid. `queued`
 * is what the file held before the command ran: unchanged, it wrote nothing.
 * The command wrote it unseen, so a secret in it is taken out, of the file too.
 */
function readOwnProgress(
  plan: CheckPlan,
  path: string,
  queued: string | null,
  secrets: readonly SecretValue[],
): CheckProgress | null {
  const written = readIfPresent(path);
  if (written === null || written === queued) return null;
  const found = parseProgress(plan, written);
  if (!found) return null;
  const before = JSON.stringify(found.progress);
  const after = jsonRedactor(secrets)(before);
  if (after === before) return found;
  const clean = parseProgress(plan, after);
  if (clean) writeProgress(path, clean.progress);
  return clean;
}

/** Finds the values as JSON text holds them: escaped, whole or line by line. */
function jsonRedactor(secrets: readonly SecretValue[]): SecretRedactor {
  return createSecretRedactor(
    secrets.flatMap(({ name, value }) =>
      [value, ...value.split('\n').map((line) => line.trim())].map((text) => ({
        name,
        value: JSON.stringify(text).slice(1, -1),
      })),
    ),
  );
}

function parseProgress(plan: CheckPlan, raw: string): CheckProgress | null {
  if (plan.progress === 'test') {
    const parsed = parseTestProgress(raw);
    return parsed.ok ? { kind: 'test', progress: parsed.value } : null;
  }
  const parsed = parseTaskProgress(raw);
  return parsed.ok ? { kind: 'task', progress: parsed.value } : null;
}

/**
 * A self-reporting command that was killed leaves its file `running`: end it
 * as failed so the widget stops following it.
 */
function finalizeOwnProgress(found: CheckProgress, path: string, at: number): void {
  if (found.progress.status !== 'running') return;
  Object.assign(found.progress, { status: 'failed', finishedAt: at, updatedAt: at });
  writeProgress(path, found.progress);
}

/** tsc with `--diagnostics`, so the widget can say how many files and lines it checked. */
export function withTscDiagnostics(command: string): string {
  return /\s--(extendedD|d)iagnostics\b/.test(command) ? command : `${command} --diagnostics`;
}

function stepCommand(plan: CheckPlan, step: CheckStep): string {
  if (plan.tscDiagnostics && step.tool === 'tsc') return withTscDiagnostics(step.command);
  return plan.vitest && (step.tool === 'vitest' || step.tool === 'script')
    ? withVitestReporter(step.command)
    : step.command;
}

const TEST_EVENTS = { [TEST_EVENTS_VAR]: '1' };

/**
 * What a step's env adds: that test events are read, where a self-reporting
 * command writes, or node's reporter.
 */
function stepEnv(plan: CheckPlan, step: CheckStep, progressPath: string): NodeJS.ProcessEnv {
  const own = plan.progressEnv ? { [plan.progressEnv]: progressPath } : {};
  // A task run (`verify`) shows no tests, so it has no use for their events.
  if (plan.progress !== 'test') return own;
  if (plan.progressEnv || !step.nodeTest) return { ...TEST_EVENTS, ...own };
  return { ...TEST_EVENTS, ...nodeTestEnv(step.nodeTest, process.env.NODE_OPTIONS) };
}

/** Runs the plan's steps in order (stopping at none: every step reports). */
/** How the plan's steps ended: the last exit code and the output tail. */
interface StepsOutcome {
  exitCode: number;
  tail: string[];
}

async function runSteps(
  plan: CheckPlan,
  run: RunProgress,
  options: RunCheckOptions,
  signal: AbortSignal,
): Promise<StepsOutcome> {
  const now = options.now ?? Date.now;
  const secrets = options.secrets ?? [];
  const redact = createSecretRedactor(secrets);
  let exitCode = 0;
  let tail: string[] = [];
  for (const [index, step] of plan.steps.entries()) {
    if (signal.aborted) break;
    const started = now();
    const own = secrets.filter(({ name }) => step.secrets?.includes(name));
    const secretEnv = Object.fromEntries(own.map(({ name, value }) => [name, value]));
    const outcome = await runStep(
      stepCommand(plan, step),
      plan.cwd,
      { ...secretEnv, ...worktreePortEnv(plan.cwd), ...stepEnv(plan, step, options.progressPath) },
      signal,
      run.follow(index, now),
      redact,
    );
    run.finishStep(index, outcome, now() - started);
    if (outcome.exitCode !== 0 || !tail.length) tail = outcome.tail;
    if (outcome.exitCode !== 0 && exitCode === 0) exitCode = outcome.exitCode;
  }
  return { exitCode, tail };
}

/**
 * Runs `plan` to the end, or until `signal` aborts or `timeoutMs` passes.
 * Never rejects: a failure to run is a failed result.
 */
export async function runCheck(plan: CheckPlan, options: RunCheckOptions): Promise<CheckRunResult> {
  const now = options.now ?? Date.now;
  const started = now();
  // Before the file says `running`: a sweep ends a running file with no live owner.
  claimRun(options.progressPath);
  try {
    return await followRun(plan, options, now, started);
  } finally {
    releaseRun(options.progressPath);
  }
}

async function followRun(
  plan: CheckPlan,
  options: RunCheckOptions,
  now: () => number,
  started: number,
): Promise<CheckRunResult> {
  const queued = plan.progressEnv ? readIfPresent(options.progressPath) : null;
  const run = new RunProgress(plan, options.progressPath, now);
  let stopped: CheckRunResult['stopped'];
  let outcome: StepsOutcome = { exitCode: 1, tail: [] };
  let inflight: Promise<unknown> = Promise.resolve();
  try {
    outcome = await runAsync(
      (signal) => {
        const steps = runSteps(plan, run, options, signal);
        inflight = steps.catch(() => {});
        return steps;
      },
      {
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        timeoutError: () => new CheckTimeout(),
      },
    );
  } catch (error) {
    // The interrupted step's process group got SIGTERM (SIGKILL after the
    // grace): wait for it to exit so the file is final when this returns.
    await Promise.race([inflight, sleep(STOP_WAIT_MS)]);
    stopped = error instanceof CheckTimeout ? 'timeout' : 'cancelled';
    outcome = {
      exitCode: 130,
      tail: [stopped === 'timeout' ? `timed out after ${options.timeoutMs} ms` : 'cancelled'],
    };
  }
  const failed = outcome.exitCode !== 0;
  const own = run.close(failed, now());
  const reported = plan.progressEnv
    ? readOwnProgress(plan, options.progressPath, queued, options.secrets ?? [])
    : null;
  if (reported) finalizeOwnProgress(reported, options.progressPath, now());
  // The command never reported: end the queued file, or it stays `running`.
  else if (queued !== null) writeProgress(options.progressPath, own.progress);
  const progress = reported ?? own;
  return {
    exitCode: outcome.exitCode,
    durationMs: now() - started,
    stopped: stopped || undefined,
    progress,
    understood: run.understood,
    tail: outcome.tail,
  };
}

class CheckTimeout extends Error {
  constructor() {
    super('check timed out');
  }
}
