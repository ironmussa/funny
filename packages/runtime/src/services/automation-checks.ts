/**
 * An automation's check: a command that looks for problems, run in a clean
 * temporary checkout of the head of the default branch (openspec
 * repo-automations, D2-D3). Each non-empty line it prints is a finding; the
 * server decides which ones are new. The user's own checkout is not read, and
 * the command's environment holds no secret.
 */

import { randomUUID } from 'node:crypto';

import {
  execute,
  fetchRemote,
  getDefaultBranch,
  getRemoteUrl,
  gitRead,
  type GitIdentityOptions,
  SHELL,
} from '@funny/core/git';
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
import { secretEnvNames } from './factory-steps.js';
import { sweepLeftoverCheckouts, TempCheckouts } from './temp-checkouts.js';

const ns = 'automation-checks';
const MINUTE_MS = 60_000;
/** How much of a failed command's error output the reason carries. */
const REASON_TAIL = 400;
/** A finished job is kept this long for the server to read it. */
const FINISHED_JOB_MS = 30 * MINUTE_MS;

interface CheckJob {
  projectId: string;
  userId: string;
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

const refused = (reason: string): CheckResult => ({ ok: false, reason });

/** The head of the default branch, as the remote has it now; or why it is not known. */
async function defaultBranchHead(
  request: CheckRequest,
): Promise<{ branch: string; commit: string } | { reason: string }> {
  const { projectPath, identity } = request;
  const remote = await getRemoteUrl(projectPath);
  const hasRemote = remote.isOk() && !!remote.value;
  if (hasRemote) {
    // An old default branch would show as gone what is still there.
    const fetched = await fetchRemote(projectPath, identity);
    if (fetched.isErr() || !fetched.value) return { reason: 'the repository could not be fetched' };
  }
  const detected = await getDefaultBranch(projectPath);
  const branch = detected.isOk() ? detected.value : null;
  if (!branch) return { reason: 'the default branch is not known' };
  const ref = hasRemote ? `refs/remotes/origin/${branch}` : `refs/heads/${branch}`;
  const head = await gitRead(['rev-parse', '--verify', `${ref}^{commit}`], {
    cwd: projectPath,
    reject: false,
  });
  if (head.exitCode !== 0) return { reason: `the default branch ${branch} has no commit here` };
  return { branch, commit: head.stdout.trim() };
}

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
  request: CheckRequest,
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

/** Run a check from the fetch to its findings. The temporary checkout is always removed. */
export async function runCheck(request: CheckRequest, signal: AbortSignal): Promise<CheckResult> {
  await sweepLeftoverCheckouts(request.projectPath);
  const head = await defaultBranchHead(request);
  if ('reason' in head) return refused(head.reason);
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

// ── Job registry ──────────────────────────────────────────────

const jobs = new Map<string, CheckJob>();

function forgetOldJobs(now: number): void {
  for (const [id, job] of jobs) {
    if (job.finishedAt !== undefined && now - job.finishedAt > FINISHED_JOB_MS) jobs.delete(id);
  }
}

/** Start a check and answer its job's id; the server polls it. */
export function startCheckJob(
  owner: { projectId: string; userId: string },
  request: CheckRequest,
): string {
  const startedAt = Date.now();
  forgetOldJobs(startedAt);
  const id = randomUUID();
  const job: CheckJob = { ...owner, controller: new AbortController() };
  jobs.set(id, job);
  void runCheck(request, job.controller.signal)
    .catch((error) => {
      log.error('Automation check failed unexpectedly', {
        namespace: ns,
        projectId: owner.projectId,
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
        projectId: owner.projectId,
        ok: result.ok,
        findings: result.ok ? result.lines.length : undefined,
        reason: result.ok ? undefined : result.reason,
        durationMs,
      });
    });
  return id;
}

/** A job of this user and project; another's is not found. */
function ownJob(owner: { projectId: string; userId: string }, id: string): CheckJob | null {
  const job = jobs.get(id);
  return job && job.projectId === owner.projectId && job.userId === owner.userId ? job : null;
}

export function readCheckJob(
  owner: { projectId: string; userId: string },
  id: string,
): CheckJobAnswer | null {
  const job = ownJob(owner, id);
  if (!job) return null;
  return job.result ? { state: 'done', result: job.result } : { state: 'running' };
}

/** Stop a check (its processes are killed); whether there was one. */
export function cancelCheckJob(owner: { projectId: string; userId: string }, id: string): boolean {
  const job = ownJob(owner, id);
  if (!job) return false;
  job.controller.abort();
  jobs.delete(id);
  return true;
}
