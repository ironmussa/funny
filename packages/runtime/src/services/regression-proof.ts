/**
 * Regression proof service: runs the changed test files against the head
 * commit (they must pass, twice) and against the base commit (they must fail,
 * by an assertion) to prove a fix.
 *
 * Both phases run in temporary detached worktrees prepared the same way (the
 * flow's setup command, else the head's `.funny.json` `postCreate`, e.g. a
 * dependency install), so a difference between
 * them is the code's, not the checkout's. The head runs first: when it fails,
 * the environment or the fix is broken and the base says nothing. A base
 * failure counts when it is an assertion, or a missing new module: the test
 * files could not load, every module the output reports as missing is a file
 * the pull request adds and the base does not have, and the output reports no
 * other load error. A timeout, a setup failure or a test file that cannot load
 * for any other reason (a syntax error, a missing module the pull request does
 * not add or that cannot be identified) is inconclusive and fails the proof.
 * The whole proof shares one time budget.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

import {
  changedFilesBetween,
  copyFilesFromCommit,
  createTempWorktree,
  evidenceGit,
  execute,
  gitNetwork,
  mergeBase,
  removeTempWorktree,
  SHELL,
  sweepTempWorktrees,
} from '@funny/core/git';
import {
  commandQueues,
  postCreateCommands,
  queueLimit,
  readProjectConfig,
  resolveSetupSettings,
  SETUP_QUEUE,
  type PostCreateCommand,
  type QueueRelease,
} from '@funny/core/ports';

import { log } from '../lib/logger.js';
import {
  isMissingNewModule,
  missingModuleReports,
  withoutMissingModuleReports,
  type BaseFailureContext,
} from './regression-proof-missing-module.js';

const ns = 'regression-proof';

export type ProofVerdict = 'pass' | 'fail' | 'skipped';

export interface ProofRule {
  globs: string[];
  command: string;
  cwd?: string;
}

export interface ProofRequest {
  headSha: string;
  defaultBranch: string;
  rules: ProofRule[];
  supportGlobs: string[];
  /**
   * Run in each temporary worktree before the tests (e.g. `bun install
   * --frozen-lockfile`); when absent, the head's `.funny.json` `postCreate`.
   */
  setupCommand?: string;
  /** The budget of the whole proof: setup and every test run, both phases. */
  timeoutMs: number;
  /**
   * Fetch `headSha` when this checkout does not have it (a commit pushed from
   * elsewhere). Off by default: such a commit is someone else's code, and
   * proving it runs its setup and tests here. The server turns it on only for
   * a thread isolated in a sandbox.
   */
  fetchHead?: boolean;
}

/**
 * Why a proof failed: `test` when the agent can fix it (the tests fail on the
 * head, do not catch the bug, or do not fail by an assertion on the base),
 * `environment` when it cannot (setup, git, time, a stop).
 */
export type ProofFailureKind = 'test' | 'environment';

export interface ProofResult {
  verdict: ProofVerdict;
  /** Set on a `fail`. */
  failureKind?: ProofFailureKind;
  /** The commit the proof ran against. */
  headSha: string;
  finding?: string;
  files: string[];
  commands: string[];
  baseSha: string;
  /** A pass keeps the base's failing output (the evidence); a fail, the failing run's. */
  outputTail: string;
}

export type ProofJobState = 'running' | 'done';

export interface ProofJob {
  id: string;
  headSha: string;
  state: ProofJobState;
  result?: ProofResult;
  controller: AbortController;
}

const DEFAULT_SUPPORT_GLOBS = [
  '**/__fixtures__/**',
  '**/fixtures/**',
  '**/__snapshots__/**',
  '**/__mocks__/**',
  '**/test-utils/**',
  '**/testing/**',
];

/** How many times the head runs: a test that passes once and fails once is flaky. */
const HEAD_RUNS = 2;
/** Test runners print a lot; only the tail is kept, but the run must not be killed for it. */
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
const OUTPUT_TAIL = 4000;

/**
 * Output of a test file that never ran its assertions: it could not load.
 * Such a base failure proves nothing about the bug.
 */
const LOAD_ERROR =
  /Cannot find module|Cannot find package|Module not found|ERR_MODULE_NOT_FOUND|Could not resolve|SyntaxError|ReferenceError: .* is not defined|error: .*not found/i;

/**
 * Whether `file` matches the glob `pattern`: `**` spans directories (`**\/`
 * also matches none, so `**\/*.test.ts` matches a root file), `*` stays inside
 * one, `?` is one character.
 */
export function matchesGlob(file: string, pattern: string): boolean {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === '*' && pattern[i + 1] === '*') {
      const slash = pattern[i + 2] === '/';
      source += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`).test(file);
}

/**
 * Whether `file` matches a glob list: a `!` pattern excludes what it matches,
 * so the file must match a plain pattern and no `!` one. A list of `!`
 * patterns only matches nothing.
 */
export function matchesGlobList(file: string, patterns: string[]): boolean {
  let included = false;
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (matchesGlob(file, pattern.slice(1))) return false;
    } else if (!included && matchesGlob(file, pattern)) {
      included = true;
    }
  }
  return included;
}

function assignFilesToRules(files: string[], rules: ProofRule[]): Map<ProofRule, string[]> {
  const assignments = new Map<ProofRule, string[]>();
  for (const rule of rules) assignments.set(rule, []);
  for (const file of files) {
    const rule = rules.find((r) => matchesGlobList(file, r.globs));
    if (rule) assignments.get(rule)!.push(file);
  }
  return assignments;
}

/** The files, relative to the rule's `cwd`, each single-quoted for `sh`. */
function shellQuote(files: string[], cwd?: string): string {
  const prefix = cwd ? `${cwd.replace(/\/+$/, '')}/` : '';
  return files
    .map((f) => (prefix && f.startsWith(prefix) ? f.slice(prefix.length) : f))
    .map((f) => `'${f.replace(/'/g, "'\\''")}'`)
    .join(' ');
}

/**
 * The rule's command with every `{{files}}` replaced by the quoted files,
 * literally: a `$&` or `$'` in a file name is not a replacement pattern.
 */
export function fillCommand(command: string, files: string[], cwd?: string): string {
  return command.split('{{files}}').join(shellQuote(files, cwd));
}

export type RunOutcome =
  | { kind: 'exited'; exitCode: number; output: string }
  | { kind: 'timed-out'; output: string }
  | { kind: 'aborted'; output: string };

/**
 * Run `command` in `cwd` through the POSIX shell within the time left,
 * killing its process group. `SHELL` is `sh`, or Git Bash on Windows, where
 * a runner not started from Git Bash has no `sh` on its PATH.
 */
export async function runShellCommand(
  command: string,
  cwd: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<RunOutcome> {
  if (timeoutMs <= 0) return { kind: 'timed-out', output: '' };
  try {
    const result = await execute(SHELL, ['-c', command], {
      cwd,
      signal,
      timeout: timeoutMs,
      reject: false,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      // A test run takes minutes: it must not hold a slot git commands need.
      skipPool: true,
      // Tests may start daemons (the PTY daemon) that would outlive the
      // proof: the whole group dies when the command ends.
      killProcessGroup: true,
    });
    return {
      kind: 'exited',
      exitCode: result.exitCode,
      output: `${result.stdout}\n${result.stderr}`.slice(-OUTPUT_TAIL),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (signal.aborted) return { kind: 'aborted', output: message };
    return { kind: 'timed-out', output: message };
  }
}

const LOAD_FAILURE = 'a test file could not load (missing module or syntax error)';

/**
 * Why a failed load is inconclusive, or null when it is a missing new module:
 * every module the output reports as missing is a file the pull request adds
 * and the base does not have, and no other load error is left.
 */
function loadFailure(output: string, context?: BaseFailureContext): string | null {
  if (!context) return LOAD_FAILURE;
  const reports = missingModuleReports(output);
  const other = reports.find((report) => !isMissingNewModule(report, context));
  if (other) {
    return `the test imports '${other.specifier}', which the base commit does not have and the pull request does not add`;
  }
  if (reports.length === 0 || LOAD_ERROR.test(withoutMissingModuleReports(output))) {
    return LOAD_FAILURE;
  }
  return null;
}

/**
 * Why a base failure does not prove the test catches the bug, or null when it
 * does: a test that ran and failed an assertion, or (with a `context`) one
 * that could not load only because it imports a module the pull request adds.
 */
export function inconclusiveBaseFailure(
  outcome: RunOutcome,
  context?: BaseFailureContext,
): string | null {
  if (outcome.kind === 'timed-out') return 'it timed out';
  if (outcome.kind === 'aborted') return 'it was stopped';
  if (outcome.exitCode === 0) return null;
  return LOAD_ERROR.test(outcome.output) ? loadFailure(outcome.output, context) : null;
}

/** One phase's checkout: a temporary worktree at `sha`, prepared with the setup command. */
interface Checkout {
  path: string;
}

/** Why a checkout could not be prepared. */
interface CheckoutRefusal {
  finding: string;
  output: string;
}

class ProofRun {
  private readonly deadline: number;
  readonly tempWorktrees: string[] = [];
  /** Resolved on the first (head) checkout, then reused for the base. */
  private setupCommands: PostCreateCommand[] | null = null;

  constructor(
    readonly projectPath: string,
    readonly request: ProofRequest,
    readonly signal: AbortSignal,
  ) {
    this.deadline = Date.now() + request.timeoutMs;
  }

  remaining(): number {
    return this.deadline - Date.now();
  }

  /** A temporary worktree at `sha`, with `files` copied from the head and the setup run. */
  async checkout(
    sha: string,
    label: string,
    files: string[],
  ): Promise<{ ok: true; checkout: Checkout } | ({ ok: false } & CheckoutRefusal)> {
    const created = await createTempWorktree(this.projectPath, sha, label);
    if (created.isErr()) {
      return {
        ok: false,
        finding: `Setup failed on the ${label}: ${created.error.message}`,
        output: '',
      };
    }
    this.tempWorktrees.push(created.value);
    const refused =
      (await this.copyHeadFiles(created.value, files)) ?? (await this.setup(created.value, label));
    if (refused) return { ok: false, ...refused };
    return { ok: true, checkout: { path: created.value } };
  }

  /** Copy `files` from the head commit into the worktree; a finding when it fails. */
  private async copyHeadFiles(worktree: string, files: string[]): Promise<CheckoutRefusal | null> {
    if (files.length === 0) return null;
    const copied = await copyFilesFromCommit(
      this.projectPath,
      worktree,
      this.request.headSha,
      files,
    );
    return copied.isErr() ? { finding: `Copy failed: ${copied.error.message}`, output: '' } : null;
  }

  /**
   * The head's setup prepares both phases alike: the flow's `setup_command`,
   * else the head checkout's `.funny.json` `postCreate` (as a thread worktree).
   */
  private async setup(worktree: string, label: string): Promise<CheckoutRefusal | null> {
    this.setupCommands ??= this.request.setupCommand
      ? [{ cmd: this.request.setupCommand, queue: SETUP_QUEUE }]
      : postCreateCommands(readProjectConfig(worktree));
    // The same project queues as worktree setups (openspec worktree-setup-queue, D4):
    // the wait counts against the proof's own time budget.
    const settings = resolveSetupSettings(readProjectConfig(this.projectPath));
    for (const { cmd: command, queue } of this.setupCommands) {
      let release: QueueRelease;
      try {
        release = await commandQueues.acquire({
          project: this.projectPath,
          queue,
          limit: queueLimit(settings, queue),
          signal: AbortSignal.any([
            this.signal,
            AbortSignal.timeout(Math.max(1, this.remaining())),
          ]),
        });
      } catch {
        return {
          finding: `Setup failed on the ${label}: \`${command}\` never got a place in the ${queue} queue`,
          output: '',
        };
      }
      let setup: Awaited<ReturnType<typeof runShellCommand>>;
      try {
        setup = await runShellCommand(command, worktree, this.signal, this.remaining());
      } finally {
        release();
      }
      if (setup.kind !== 'exited' || setup.exitCode !== 0) {
        const how = setup.kind === 'exited' ? `exited ${setup.exitCode}` : setup.kind;
        return {
          finding: `Setup failed on the ${label}: \`${command}\` ${how}`,
          output: setup.output,
        };
      }
    }
    return null;
  }

  run(command: string, checkout: Checkout, cwd?: string): Promise<RunOutcome> {
    const dir = cwd ? `${checkout.path}/${cwd}` : checkout.path;
    return runShellCommand(command, dir, this.signal, this.remaining());
  }

  async cleanup(): Promise<void> {
    for (const wt of this.tempWorktrees) {
      await removeTempWorktree(this.projectPath, wt).match(
        () => {},
        () => {},
      );
    }
  }
}

export async function runProof(
  projectPath: string,
  request: ProofRequest,
  signal: AbortSignal,
): Promise<ProofResult> {
  const run = new ProofRun(projectPath, request, signal);
  try {
    const result = await proveCommit(run);
    return { ...result, headSha: request.headSha };
  } finally {
    await run.cleanup();
  }
}

type Outcome = Omit<ProofResult, 'headSha'>;

function failed(
  finding: string,
  rest: Partial<Omit<ProofResult, 'headSha' | 'verdict'>> = {},
): Outcome {
  return {
    verdict: 'fail',
    failureKind: 'environment',
    finding,
    files: [],
    commands: [],
    baseSha: '',
    outputTail: '',
    ...rest,
  };
}

/** A rule with the changed test files it covers and its filled command. */
interface ActiveRule {
  rule: ProofRequest['rules'][number];
  files: string[];
  command: string;
}

/** What a proof runs: the rules with changed tests, between a base and the head. */
interface ProofPlan {
  activeRules: ActiveRule[];
  changed: string[];
  context: { files: string[]; commands: string[]; baseSha: string };
}

/**
 * Bring the default branch and the head commit into the checkout. Answers why
 * the head is not run, when it is not here and may not be fetched.
 */
async function fetchCommits(projectPath: string, request: ProofRequest): Promise<string | null> {
  await gitNetwork(['fetch', 'origin', request.defaultBranch], {
    cwd: projectPath,
    reject: false,
    timeout: 60_000,
  });
  // A head named by the server (the pull request's, pushed from elsewhere) may
  // not be here yet: fetch that commit (GitHub serves reachable SHAs).
  const present = await evidenceGit.read(['cat-file', '-e', `${request.headSha}^{commit}`], {
    cwd: projectPath,
    reject: false,
  });
  if (present.exitCode === 0) return null;
  if (!request.fetchHead) {
    return `The commit ${request.headSha} is not in this checkout: it was pushed from elsewhere, and a commit pushed from elsewhere is only run in a sandbox. Review it and merge it yourself, or retry the run.`;
  }
  await gitNetwork(['fetch', 'origin', request.headSha], {
    cwd: projectPath,
    reject: false,
    timeout: 60_000,
  });
  return null;
}

/** The plan of a proof, or the outcome when there is nothing to run. */
async function planProof(
  projectPath: string,
  request: ProofRequest,
): Promise<{ plan: ProofPlan } | { outcome: Outcome }> {
  const baseResult = await mergeBase(
    projectPath,
    `origin/${request.defaultBranch}`,
    request.headSha,
  );
  if (baseResult.isErr()) {
    return { outcome: failed(`Could not compute merge-base: ${baseResult.error.message}`) };
  }
  const baseSha = baseResult.value;

  const changedResult = await changedFilesBetween(projectPath, baseSha, request.headSha);
  if (changedResult.isErr()) {
    return {
      outcome: failed(`Could not list changed files: ${changedResult.error.message}`, { baseSha }),
    };
  }

  // Without the placeholder the command would run the whole suite, not the
  // changed tests: that proves nothing about them.
  const unfilled = request.rules.find((rule) => !rule.command.includes('{{files}}'));
  if (unfilled) {
    return {
      outcome: failed(`Rule command has no {{files}} placeholder: ${unfilled.command}`, {
        baseSha,
      }),
    };
  }

  const activeRules = [...assignFilesToRules(changedResult.value, request.rules)].flatMap(
    ([rule, files]) =>
      files.length > 0
        ? [{ rule, files, command: fillCommand(rule.command, files, rule.cwd) }]
        : [],
  );
  const files = activeRules.flatMap((active) => active.files);
  if (files.length === 0) {
    return {
      outcome: {
        verdict: 'skipped',
        finding: 'No test files changed',
        files: [],
        commands: [],
        baseSha,
        outputTail: '',
      },
    };
  }
  const commands = activeRules.map(({ command }) => command);
  return {
    plan: { activeRules, changed: changedResult.value, context: { files, commands, baseSha } },
  };
}

/** Why one run of the head's tests refuses the proof, or null when it passed. */
function headRefusal(outcome: RunOutcome, attempt: number, plan: ProofPlan): Outcome | null {
  const { context } = plan;
  if (outcome.kind === 'aborted') return failed('Aborted', context);
  if (outcome.kind === 'timed-out') {
    return failed('The proof ran out of time on the head commit', {
      ...context,
      outputTail: outcome.output,
    });
  }
  if (outcome.exitCode === 0) return null;
  return failed(
    attempt === 1
      ? 'Tests fail on the head commit'
      : `Tests passed on the head commit, then failed on run ${attempt}: they are flaky`,
    { ...context, outputTail: outcome.output, failureKind: 'test' },
  );
}

/** Head: the tests must pass, every run. The refusal, or null. */
async function proveHead(run: ProofRun, plan: ProofPlan): Promise<Outcome | null> {
  const head = await run.checkout(run.request.headSha, 'head', []);
  if (!head.ok) return failed(head.finding, { ...plan.context, outputTail: head.output });
  for (let attempt = 1; attempt <= HEAD_RUNS; attempt++) {
    for (const { rule, command } of plan.activeRules) {
      const outcome = await run.run(command, head.checkout, rule.cwd);
      const refusal = headRefusal(outcome, attempt, plan);
      if (refusal) return refusal;
    }
  }
  return null;
}

/**
 * Base: the head's tests (and their support files) must fail by an assertion
 * or by a missing new module.
 */
async function proveBase(run: ProofRun, plan: ProofPlan): Promise<Outcome> {
  const { context } = plan;
  const supportGlobs =
    run.request.supportGlobs.length > 0 ? run.request.supportGlobs : DEFAULT_SUPPORT_GLOBS;
  const supportFiles = plan.changed.filter(
    (f) => !context.files.includes(f) && matchesGlobList(f, supportGlobs),
  );
  const base = await run.checkout(context.baseSha, 'base', [...context.files, ...supportFiles]);
  if (!base.ok) {
    return failed(`Inconclusive: ${base.finding}`, { ...context, outputTail: base.output });
  }
  const ran = await runOnBase(run, plan, base.checkout);
  if (!ran) return failed('Aborted', context);
  const baseTail = ran.output.slice(-OUTPUT_TAIL);
  // The evidence of a pass is the base failing: keep that output, not the head's.
  if (ran.caught) return { verdict: 'pass', ...context, outputTail: baseTail };
  return failed(
    ran.inconclusive
      ? `Inconclusive: the tests failed on the base commit, but not by an assertion (${ran.inconclusive})`
      : 'The tests pass on the base commit: they do not catch the bug',
    { ...context, outputTail: baseTail, failureKind: 'test' },
  );
}

/** The paths a runner may print for the checkout: as created, and with its links resolved. */
function checkoutPaths(path: string): string[] {
  try {
    return [...new Set([path, realpathSync(path)])];
  } catch {
    return [path];
  }
}

/**
 * Run every rule's tests on the base checkout: whether one failed by an
 * assertion or a missing new module (`caught`), and why a failure was neither.
 * Null when stopped.
 */
async function runOnBase(
  run: ProofRun,
  plan: ProofPlan,
  checkout: Checkout,
): Promise<{ caught: boolean; inconclusive: string | null; output: string } | null> {
  let caught = false;
  let inconclusive: string | null = null;
  let output = '';
  const paths = checkoutPaths(checkout.path);
  for (const { rule, command } of plan.activeRules) {
    const outcome = await run.run(command, checkout, rule.cwd);
    output += outcome.output;
    if (outcome.kind === 'aborted') return null;
    const why = inconclusiveBaseFailure(outcome, {
      changedFiles: plan.changed,
      cwd: rule.cwd,
      checkoutPaths: paths,
      existsOnBase: (file) => existsSync(join(checkout.path, file)),
    });
    if (why) inconclusive ??= why;
    else if (outcome.kind === 'exited' && outcome.exitCode !== 0) {
      caught = true;
      if (LOAD_ERROR.test(outcome.output)) {
        log.info('Base failure counted as a missing new module', {
          namespace: ns,
          headSha: run.request.headSha,
          modules: missingModuleReports(outcome.output).map((report) => report.specifier),
        });
      }
    }
  }
  return { caught, inconclusive, output };
}

async function proveCommit(run: ProofRun): Promise<Outcome> {
  const notRun = await fetchCommits(run.projectPath, run.request);
  if (notRun) return failed(notRun);
  const planned = await planProof(run.projectPath, run.request);
  if ('outcome' in planned) return planned.outcome;
  return (await proveHead(run, planned.plan)) ?? (await proveBase(run, planned.plan));
}

// ── Job registry ──────────────────────────────────────────────

const jobs = new Map<string, ProofJob>();

export function startProofJob(
  threadId: string,
  projectPath: string,
  request: ProofRequest,
): ProofJob {
  const existing = jobs.get(threadId);
  if (existing) {
    // Join a proof of the same commit that is still running; a finished one is
    // never reused, so a retry always runs again.
    if (existing.state === 'running' && existing.headSha === request.headSha) {
      return existing;
    }
    existing.controller.abort();
    jobs.delete(threadId);
  }

  const controller = new AbortController();
  const job: ProofJob = {
    id: randomUUID(),
    headSha: request.headSha,
    state: 'running',
    controller,
  };
  jobs.set(threadId, job);

  sweepOnce(projectPath)
    .then(() => runProof(projectPath, request, controller.signal))
    .then((result) => {
      job.result = result;
      job.state = 'done';
      log.info('Regression proof completed', { namespace: ns, threadId, verdict: result.verdict });
    })
    .catch((err) => {
      job.result = {
        verdict: 'fail',
        failureKind: 'environment',
        headSha: request.headSha,
        finding: `Proof error: ${err instanceof Error ? err.message : String(err)}`,
        files: [],
        commands: [],
        baseSha: '',
        outputTail: '',
      };
      job.state = 'done';
      log.error('Regression proof failed', { namespace: ns, threadId, error: String(err) });
    });

  return job;
}

export function getProofJob(threadId: string, proofId: string): ProofJob | null {
  const job = jobs.get(threadId);
  if (!job || job.id !== proofId) return null;
  return job;
}

/** Stop a running proof (its test processes are killed); whether there was one. */
export function cancelProofJob(threadId: string, proofId: string): boolean {
  const job = getProofJob(threadId, proofId);
  if (!job) return false;
  job.controller.abort();
  jobs.delete(threadId);
  log.info('Regression proof cancelled', { namespace: ns, threadId, proofId });
  return true;
}

/** Projects whose leftover proof worktrees this process already removed. */
const swept = new Map<string, Promise<void>>();

/**
 * Remove the proof worktrees a previous runner process left behind (it was
 * killed mid-proof), once per project, before this process's first proof
 * there. Later proofs skip it, so a running proof's worktree is never removed.
 */
function sweepOnce(projectPath: string): Promise<void> {
  let pending = swept.get(projectPath);
  if (!pending) {
    pending = sweepTempWorktrees(projectPath).match(
      (removed) => {
        if (removed > 0) {
          log.info('Removed leftover proof worktrees', { namespace: ns, projectPath, removed });
        }
      },
      (error) => {
        log.warn('Could not sweep leftover proof worktrees', {
          namespace: ns,
          projectPath,
          error: error.message,
        });
      },
    );
    swept.set(projectPath, pending);
  }
  return pending;
}
