/**
 * An automation's check: a command that looks for problems in a clean checkout
 * of the head of the default branch: the workspace of its run's thread
 * (openspec automation-workspace, D3), or a temporary worktree when a member
 * tries it (openspec repo-automations, D2-D3). Each non-empty line it prints is
 * a finding; the server decides which ones are new. The user's own checkout is
 * not read, and the command's environment holds no secret.
 */

import { randomUUID } from 'node:crypto';

import { execute, gitRead, type GitIdentityOptions, SHELL } from '@funny/core/git';
import { workIn } from '@funny/core/git/working-folders';
import {
  CHECKS_QUEUE,
  commandQueues,
  postCreateCommands,
  queueLimit,
  readProjectConfig,
  resolveSetupSettings,
} from '@funny/core/ports';
import {
  CHECK_PREPARATION_MINUTES,
  type CheckJobAnswer,
  type CheckResult,
  MAX_CHECK_FINDINGS,
  MAX_CHECK_OUTPUT_BYTES,
} from '@funny/shared/contracts/automation-checks';
import type { AutomationCheck } from '@funny/shared/contracts/automations';

import { log } from '../lib/logger.js';
import { recordHistogram } from '../lib/telemetry.js';
import { defaultBranchHead } from './default-branch-head.js';
import { secretEnvNames } from './factory-steps.js';
import { sweepLeftoverCheckouts, TempCheckouts } from './temp-checkouts.js';

const ns = 'automation-checks';
const MINUTE_MS = 60_000;
/** How much of a failed command's error output the reason carries. */
const REASON_TAIL = 400;
/** A finished job is kept this long for the server to read it. */
const FINISHED_JOB_MS = 30 * MINUTE_MS;

/** Whose check it is, and what it is about: only the same two find it again. */
export interface CheckOwner {
  userId: string;
  /** `project:<id>` for a trial, `thread:<id>` for a run's. */
  scope: `project:${string}` | `thread:${string}`;
}

interface CheckJob extends CheckOwner {
  controller: AbortController;
  result?: CheckResult;
  finishedAt?: number;
}

export interface CheckRequest {
  projectPath: string;
  check: AutomationCheck;
  /** Whose GitHub token fetches the default branch. The command never gets it. */
  identity?: GitIdentityOptions;
}

/** A check in the workspace of a run's thread, which is ready. */
export interface ThreadCheckRequest {
  projectPath: string;
  check: AutomationCheck;
  /** The thread's checkout, and the branch whose head it was made from. */
  workspace: { path: string; branch: string };
}

const refused = (reason: string): CheckResult => ({ ok: false, reason });

/**
 * The command as `bash` gets it: the variables that hold a secret are dropped
 * first. `pipefail`, or `tool | jq` would hide that the tool failed.
 */
function shellArgs(command: string): string[] {
  const names = secretEnvNames(process.env).filter((name) => /^\w+$/.test(name));
  const unset = names.length > 0 ? `unset ${names.join(' ')}\n` : '';
  return ['-o', 'pipefail', '-c', `${unset}${command}`];
}

/** Run the check's command in `cwd` and read its findings. */
async function runCommand(
  check: AutomationCheck,
  cwd: string,
  signal: AbortSignal,
): Promise<{ lines: string[] } | { reason: string }> {
  const timeout = check.timeout_minutes * MINUTE_MS;
  const startedAt = Date.now();
  try {
    const ran = await execute(
      process.platform === 'win32' ? SHELL : 'bash',
      shellArgs(check.command),
      {
        cwd,
        signal,
        timeout,
        reject: false,
        maxOutputBytes: MAX_CHECK_OUTPUT_BYTES,
        // It takes minutes: it must not hold a slot git commands need.
        skipPool: true,
        killProcessGroup: true,
      },
    );
    if (!check.findings_exit_codes.includes(ran.exitCode)) {
      const output = ran.stderr.trim().slice(-REASON_TAIL);
      return { reason: `the command exited ${ran.exitCode}${output ? `: ${output}` : ''}` };
    }
    const lines = ran.stdout.split(/\r?\n/).filter((line) => line.trim() !== '');
    if (lines.length > MAX_CHECK_FINDINGS) {
      return { reason: `it gave ${lines.length} findings, more than ${MAX_CHECK_FINDINGS}` };
    }
    return { lines };
  } catch (error) {
    if (signal.aborted) return { reason: 'it was stopped' };
    if (Date.now() - startedAt >= timeout) {
      return { reason: `the command took longer than ${check.timeout_minutes} min` };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { reason: message.slice(0, REASON_TAIL) };
  }
}

/** Wait for a place in the project's checks queue, then run the command. */
async function runInQueue(
  request: Pick<CheckRequest, 'projectPath' | 'check'>,
  cwd: string,
  signal: AbortSignal,
  waitMs: number,
): Promise<{ lines: string[] } | { reason: string }> {
  const settings = resolveSetupSettings(readProjectConfig(request.projectPath));
  let release: () => void;
  try {
    release = await commandQueues.acquire({
      project: request.projectPath,
      queue: CHECKS_QUEUE,
      limit: queueLimit(settings, CHECKS_QUEUE),
      signal: AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, waitMs))]),
    });
  } catch {
    return { reason: `it never got a place in the ${CHECKS_QUEUE} queue` };
  }
  try {
    return await runCommand(request.check, cwd, signal);
  } finally {
    release();
  }
}

/** Run a check on trial, from the fetch to its findings. The temporary checkout is always removed. */
export function runCheck(request: CheckRequest, signal: AbortSignal): Promise<CheckResult> {
  return workIn(request.projectPath, () => runTrialCheck(request, signal));
}

async function runTrialCheck(request: CheckRequest, signal: AbortSignal): Promise<CheckResult> {
  await sweepLeftoverCheckouts(request.projectPath);
  const found = await defaultBranchHead(request.projectPath, request.identity);
  if (found.isErr()) return refused(found.error);
  const head = found.value;
  const checkouts = new TempCheckouts(
    request.projectPath,
    signal,
    CHECK_PREPARATION_MINUTES * MINUTE_MS,
  );
  try {
    const created = await checkouts.create(head.commit, `check-${randomUUID().slice(0, 8)}`);
    if (!created.ok) return refused(created.finding);
    const { path } = created.checkout;
    const failed = await checkouts.setup(
      path,
      `check of ${head.branch}`,
      postCreateCommands(readProjectConfig(path)),
    );
    if (failed) return refused(`${failed.finding}\n${failed.output.slice(-REASON_TAIL)}`.trim());
    const ran = await runInQueue(request, path, signal, checkouts.remaining());
    return 'reason' in ran
      ? refused(ran.reason)
      : { ok: true, commit: head.commit, branch: head.branch, lines: ran.lines };
  } finally {
    await checkouts.cleanup();
  }
}

/** Run a check where its thread lives. What the command leaves there stays: the agent is told. */
export async function runThreadCheck(
  request: ThreadCheckRequest,
  signal: AbortSignal,
): Promise<CheckResult> {
  const { path, branch } = request.workspace;
  const head = await gitRead(['rev-parse', '--verify', 'HEAD^{commit}'], {
    cwd: path,
    reject: false,
  });
  if (head.exitCode !== 0) return refused('its workspace has no commit');
  const waitMs = CHECK_PREPARATION_MINUTES * MINUTE_MS;
  const ran = await workIn(path, () => runInQueue(request, path, signal, waitMs));
  return 'reason' in ran
    ? refused(ran.reason)
    : { ok: true, commit: head.stdout.trim(), branch, lines: ran.lines };
}

// ── Job registry ──────────────────────────────────────────────

const jobs = new Map<string, CheckJob>();

function forgetOldJobs(now: number): void {
  for (const [id, job] of jobs) {
    if (job.finishedAt !== undefined && now - job.finishedAt > FINISHED_JOB_MS) jobs.delete(id);
  }
}

/** Start a check and answer its job's id; the server polls it. */
export function startCheckJob(
  owner: CheckOwner,
  run: (signal: AbortSignal) => Promise<CheckResult>,
): string {
  const startedAt = Date.now();
  forgetOldJobs(startedAt);
  const id = randomUUID();
  const job: CheckJob = { ...owner, controller: new AbortController() };
  jobs.set(id, job);
  void run(job.controller.signal)
    .catch((error) => {
      log.error('Automation check failed unexpectedly', {
        namespace: ns,
        scope: owner.scope,
        error: String(error),
      });
      return refused('the check could not run on the runner');
    })
    .then((result) => {
      job.result = result;
      job.finishedAt = Date.now();
      const durationMs = job.finishedAt - startedAt;
      recordHistogram('automation.check.duration', durationMs, {
        unit: 'ms',
        attributes: { outcome: result.ok ? 'ok' : 'failed' },
      });
      log.info('Automation check finished', {
        namespace: ns,
        scope: owner.scope,
        ok: result.ok,
        findings: result.ok ? result.lines.length : undefined,
        reason: result.ok ? undefined : result.reason,
        durationMs,
      });
    });
  return id;
}

/** A job of this user and scope; another's is not found. */
function ownJob(owner: CheckOwner, id: string): CheckJob | null {
  const job = jobs.get(id);
  return job && job.scope === owner.scope && job.userId === owner.userId ? job : null;
}

export function readCheckJob(owner: CheckOwner, id: string): CheckJobAnswer | null {
  const job = ownJob(owner, id);
  if (!job) return null;
  return job.result ? { state: 'done', result: job.result } : { state: 'running' };
}

/** Stop a check (its processes are killed); whether there was one. */
export function cancelCheckJob(owner: CheckOwner, id: string): boolean {
  const job = ownJob(owner, id);
  if (!job) return false;
  job.controller.abort();
  jobs.delete(id);
  return true;
}
