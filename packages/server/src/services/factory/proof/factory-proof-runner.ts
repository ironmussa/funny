/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * Running a regression proof on a run's thread (change factory-quality-gates):
 * start the job on the enabler's runner, poll it until done, and read its
 * result. Shared by the `regression_proof` / `merge` steps (the action
 * provider) and the watcher, which re-proves a new head while a run waits on
 * auto-merge. Also what a verdict means: whether it allows a merge, and the
 * check run that publishes it.
 */

import { sleep as interruptibleSleep } from '@funny/shared/async';
// What a run stores of a proof is the contract's shape (`RegressionProofRecord` in `runs`).
import {
  factoryRegressionProofSchema,
  type FactoryChangeKind,
  type FactoryRegressionProof as RegressionProofRecord,
} from '@funny/shared/contracts/factory';
import type { RegressionProofOpts } from '@funny/workflows/compiler';
import type { Result } from 'neverthrow';
import { z } from 'zod';

import type { FactoryProofCheck } from '../host/index.js';

/** Start, poll and stop a proof job on the runner of a run's thread. */
export interface FactoryProofDeps {
  startProof(
    threadId: string,
    body: RegressionProofJobBody,
  ): Promise<Result<{ proofId: string; state: string }, string>>;
  pollProof(
    threadId: string,
    proofId: string,
  ): Promise<Result<{ state: string; result?: unknown }, string>>;
  /** Stop a proof the factory no longer waits for (best effort). */
  cancelProof?(threadId: string, proofId: string): Promise<void>;
  /** How often a running proof is polled (tests shorten it). */
  pollMs?: number;
  /** How long the runner may stay unreachable before a wait for it ends (tests shorten it). */
  offlineGraceMs?: number;
}

/** How often a running proof is polled. */
export const PROOF_POLL_MS = 5_000;

/**
 * How long the runner may stay unreachable when a proof is started, or while
 * it runs. A runner that restarts (a deploy, a dev reload) is offline for a few
 * seconds; one that lost a running proof then answers `proof-not-found`, which
 * starts the job again. Bounded: `merge` holds the repository's merge lane.
 */
const PROOF_OFFLINE_GRACE_MS = 180_000;

/** The prefix of a request error that never reached the runner. */
import { RUNNER_UNAVAILABLE_PREFIX, type RegressionProofJobBody } from '../runner-jobs/index.js';

/** The runner's proof result (`ProofResult` of the runtime). */
const PROOF_RESULT = factoryRegressionProofSchema
  .pick({
    verdict: true,
    finding: true,
    files: true,
    commands: true,
    baseSha: true,
    outputTail: true,
  })
  .extend({
    failureKind: z.enum(['test', 'environment']).optional(),
    /** The mode the runner ran; absent from a runner older than the modes. */
    mode: z.enum(['regression', 'head-only']).optional(),
    headSha: z.string().optional(),
  });
/** A runner's result, with the kind of change it proves. */
export type ProofResultBody = z.infer<typeof PROOF_RESULT> & { kind: FactoryChangeKind };

/** How many times the tests of a kind proved on the head alone must pass there. */
const HEAD_ONLY_RUNS = {
  // Two runs show little about a change whose purpose is usually stability.
  tests: 5,
  cleanup: 2,
} satisfies Record<Exclude<FactoryChangeKind, 'behavior'>, number>;

export type ProofRun =
  | { kind: 'result'; result: ProofResultBody }
  /** It could not run or be read: no verdict. `runnerOffline`: the runner stayed away past the grace. */
  | { kind: 'unavailable'; why: string; runnerOffline: boolean };

/** What a caller proves, besides the flow's own options. */
interface ProofSubject {
  /** The kind of change to prove (openspec factory-change-kinds, D3). */
  kind?: FactoryChangeKind;
  /** Prove this commit instead of the checkout's HEAD (a head pushed from elsewhere). */
  headSha?: string;
  /** Let the runner fetch `headSha` when its checkout lacks it: only for a sandbox thread. */
  fetchHead?: boolean;
}

/** The job the runner is asked for. */
function proofJobBody(
  opts: RegressionProofOpts,
  timeoutMs: number,
  { kind = 'behavior', headSha, fetchHead = false }: ProofSubject,
): RegressionProofJobBody {
  const body: RegressionProofJobBody = {
    rules: opts.rules ?? [],
    supportGlobs: opts.supportGlobs ?? [],
    setupCommand: opts.setupCommand,
    timeoutMs,
  };
  if (headSha) {
    body.headSha = headSha;
    body.fetchHead = fetchHead;
  }
  if (kind !== 'behavior') {
    body.mode = 'head-only';
    body.headRuns = HEAD_ONLY_RUNS[kind];
  }
  return body;
}

/**
 * Run the proof of `threadId`'s checkout on its runner and wait for it. The
 * runner resolves the commit and the default branch; `timeoutMs` bounds the
 * whole proof there, and the job is stopped when the caller stops waiting.
 */
export async function proveOnRunner(
  proof: FactoryProofDeps,
  threadId: string,
  opts: RegressionProofOpts,
  signal: AbortSignal,
  subject: ProofSubject = {},
): Promise<ProofRun> {
  const timeoutMs = opts.timeoutMs ?? 600_000;
  const body = proofJobBody(opts, timeoutMs, subject);
  const waits: ProofWaits = {
    pollMs: proof.pollMs ?? PROOF_POLL_MS,
    graceMs: proof.offlineGraceMs ?? PROOF_OFFLINE_GRACE_MS,
    signal,
  };
  const started = await startWhenOnline(proof, threadId, body, waits);
  if (started.kind === 'not-started') return notStarted('could not start', started);
  const job: PolledJob = {
    threadId,
    body,
    kind: subject.kind ?? 'behavior',
    proofId: started.proofId,
    restarted: false,
    offlineSince: null,
    // The runner's budget plus slack for its git fetch and cleanup, from when the proof started.
    deadline: Date.now() + timeoutMs + 60_000,
  };
  let wait = 0;

  while (Date.now() < job.deadline) {
    await interruptibleSleep(wait, signal).catch(() => undefined);
    if (signal.aborted) break;
    const look = await pollProofJob(proof, job, waits);
    if (look.kind === 'done') return look.run;
    wait = look.kind === 'restarted' ? 0 : waits.pollMs;
  }

  await proof.cancelProof?.(threadId, job.proofId);
  return unavailable(signal.aborted ? RUN_STOPPED : 'timed out waiting for the proof.');
}

const RUN_STOPPED = 'the run was stopped.';

const unavailable = (why: string, runnerOffline = false): ProofRun => ({
  kind: 'unavailable',
  why,
  runnerOffline,
});

/** How the waits for a proof's runner go. */
interface ProofWaits {
  /** Time between two tries. */
  pollMs: number;
  /** How long the runner may stay unreachable. */
  graceMs: number;
  signal: AbortSignal;
}

type ProofStart =
  | { kind: 'started'; proofId: string }
  /** The run was stopped, the runner stayed away past the grace, or it refused (`error`). */
  | { kind: 'not-started'; cause: 'stopped' | 'offline' | 'refused'; error: string };

const notStarted = (
  what: string,
  { cause, error }: Extract<ProofStart, { kind: 'not-started' }>,
): ProofRun =>
  cause === 'stopped' ? unavailable(error) : unavailable(`${what}: ${error}`, cause === 'offline');

/**
 * Start the proof, trying again while the runner cannot be reached, for up to
 * the grace. Such a request never reached the runner, so none starts twice; any
 * other error ends the wait. Nothing is started once the run was stopped.
 */
async function startWhenOnline(
  proof: FactoryProofDeps,
  threadId: string,
  body: RegressionProofJobBody,
  { pollMs, graceMs, signal }: ProofWaits,
): Promise<ProofStart> {
  let offlineSince: number | null = null;
  while (!signal.aborted) {
    const started = await proof.startProof(threadId, body);
    if (started.isOk()) return { kind: 'started', proofId: started.value.proofId };
    const { error } = started;
    if (!isRunnerOffline(error)) return { kind: 'not-started', cause: 'refused', error };
    offlineSince ??= Date.now();
    if (Date.now() - offlineSince >= graceMs) {
      return { kind: 'not-started', cause: 'offline', error };
    }
    await interruptibleSleep(pollMs, signal).catch(() => undefined);
  }
  return { kind: 'not-started', cause: 'stopped', error: RUN_STOPPED };
}

/** Whether a request failed because the runner could not be reached. */
const isRunnerOffline = (error: string) => error.startsWith(RUNNER_UNAVAILABLE_PREFIX);

/** The proof job being waited for; `proofId` changes when it is started again. */
interface PolledJob {
  threadId: string;
  body: RegressionProofJobBody;
  kind: FactoryChangeKind;
  proofId: string;
  /** It was started again once already. */
  restarted: boolean;
  /** When the runner stopped answering, while it stays unreachable. */
  offlineSince: number | null;
  /** When the wait for its verdict ends. */
  deadline: number;
}

type JobLook = { kind: 'done'; run: ProofRun } | { kind: 'running' } | { kind: 'restarted' };

/**
 * One look at the job: its verdict, still running, or started again. An
 * unreachable runner counts as running for the grace: it is usually
 * restarting, and once back it answers `proof-not-found`.
 */
async function pollProofJob(
  proof: FactoryProofDeps,
  job: PolledJob,
  waits: ProofWaits,
): Promise<JobLook> {
  const polled = await proof.pollProof(job.threadId, job.proofId);
  if (polled.isErr() && isRunnerOffline(polled.error)) {
    job.offlineSince ??= Date.now();
    if (Date.now() - job.offlineSince < waits.graceMs) return { kind: 'running' };
    return { kind: 'done', run: unavailable(`poll failed: ${polled.error}`, true) };
  }
  job.offlineSince = null;
  if (polled.isErr()) return restartLostJob(proof, job, polled.error, waits);
  if (polled.value.state !== 'done') return { kind: 'running' };
  const parsed = PROOF_RESULT.safeParse(polled.value.result);
  return {
    kind: 'done',
    run: parsed.success
      ? { kind: 'result', result: { ...parsed.data, kind: provedKind(parsed.data, job.kind) } }
      : unavailable('the runner sent no readable result.'),
  };
}

/**
 * The kind a result proves: the one asked for, unless the runner is older than
 * the modes and ran the strict proof instead.
 */
const provedKind = (
  result: Pick<z.infer<typeof PROOF_RESULT>, 'mode'>,
  asked: FactoryChangeKind,
): FactoryChangeKind => (result.mode === 'head-only' ? asked : 'behavior');

/**
 * The runner lost the job (it restarted): start it once more, waiting for a
 * runner that went away again; any other error ends the wait.
 */
async function restartLostJob(
  proof: FactoryProofDeps,
  job: PolledJob,
  error: string,
  waits: ProofWaits,
): Promise<JobLook> {
  if (error !== 'proof-not-found' || job.restarted) {
    return { kind: 'done', run: unavailable(`poll failed: ${error}`) };
  }
  job.restarted = true;
  const asked = Date.now();
  const again = await startWhenOnline(proof, job.threadId, job.body, waits);
  if (again.kind === 'not-started') {
    return { kind: 'done', run: notStarted('could not restart', again) };
  }
  job.proofId = again.proofId;
  // The wait for the runner is not the proof's time, or it would be started only to be stopped.
  job.deadline += Date.now() - asked;
  return { kind: 'restarted' };
}

/**
 * Whether the issue needs a regression test: never with an exempt label,
 * else per `requireTest` (default `always`; `labels` means only issues with
 * one of `labels`).
 */
export function regressionTestRequired(
  opts: Pick<RegressionProofOpts, 'requireTest' | 'labels' | 'exemptLabels'>,
  issueLabels: readonly string[],
): boolean {
  if (opts.exemptLabels?.some((label) => issueLabels.includes(label))) return false;
  const requireTest = opts.requireTest ?? 'always';
  if (requireTest === 'labels') return !!opts.labels?.some((l) => issueLabels.includes(l));
  return requireTest === 'always';
}

/**
 * Whether a verdict lets the run merge: a pass, or a skip when no test is
 * required (the issue's labels, or a cleanup, which changes no behavior).
 */
export function proofAllowsMerge(
  result: Pick<RegressionProofRecord, 'verdict' | 'kind'>,
  testRequired: boolean,
): boolean {
  if (result.verdict === 'pass') return true;
  return result.verdict === 'skipped' && (!testRequired || result.kind === 'cleanup');
}

/** A proof's finding with why the claimed kind of change did not hold, also when the proof passed. */
export function withRefusal(
  finding: string | undefined,
  refusal: string | null,
): string | undefined {
  if (!refusal || finding?.includes(refusal)) return finding;
  return finding ? `${finding}. ${refusal}` : refusal;
}

/** What the run stores of a runner's result. */
export function proofRecordOf(
  result: ProofResultBody,
  /** Why the claimed kind of change did not hold, when it did not. */
  refusal: string | null = null,
  ranAt = new Date(),
): RegressionProofRecord {
  const finding = result.finding ?? (result.verdict === 'fail' ? 'failed' : undefined);
  return {
    headSha: result.headSha ?? '',
    verdict: result.verdict,
    kind: result.kind,
    finding: withRefusal(finding, refusal),
    files: result.files,
    commands: result.commands,
    baseSha: result.baseSha,
    outputTail: result.outputTail,
    ranAt: ranAt.toISOString(),
  };
}

/** GitHub's limit on a check run's summary is 65535 characters. */
const SUMMARY_LIMIT = 60_000;

/** A fenced block that cannot be closed early by the text it holds. */
function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

function passTitle(kind: RegressionProofRecord['kind']): string {
  if (kind === 'tests') return `Only tests changed: they pass ${HEAD_ONLY_RUNS.tests} times`;
  if (kind === 'cleanup') return 'Cleanup: the changed tests pass, no regression test needed';
  return 'The changed tests catch the bug';
}

/** What a pass showed, in one sentence: for `tests` and `cleanup`, nothing about a bug. */
function passSummary(kind: RegressionProofRecord['kind']): string {
  if (kind === 'tests' || kind === 'cleanup') {
    return `The changed tests pass on this commit ${HEAD_ONLY_RUNS[kind]} times. They were not run without the change: this does not show that they catch a bug.`;
  }
  return 'The changed tests pass on this commit (twice) and fail by an assertion on the commit the pull request branched from.';
}

function proofCheckTitle(proof: RegressionProofRecord, allows: boolean): string {
  if (proof.verdict === 'pass') return passTitle(proof.kind);
  if (proof.verdict === 'fail') return 'Regression proof failed';
  if (proof.kind === 'cleanup') return 'Cleanup: no regression test needed';
  return allows
    ? 'No regression test changed (none required)'
    : 'No regression test was added, but this issue needs one';
}

/** The check run that publishes a proof on its commit: success only when it allows a merge. */
export function proofCheckOf(
  proof: RegressionProofRecord,
  testRequired: boolean,
): FactoryProofCheck {
  const allows = proofAllowsMerge(proof, testRequired);
  const title = proofCheckTitle(proof, allows);
  const lines = [proof.verdict === 'pass' ? passSummary(proof.kind) : (proof.finding ?? title)];
  // A pass has a finding only when the kind of change it was claimed to be did not hold.
  if (proof.verdict === 'pass' && proof.finding) lines.push('', proof.finding);
  if (proof.carriedFrom) {
    lines.push(
      '',
      `The tests ran on \`${proof.carriedFrom}\`; this commit only merges the base branch into it, and its checks pass.`,
    );
  }
  if (proof.baseSha) lines.push('', `Base: \`${proof.baseSha}\``);
  if (proof.files?.length) lines.push('', '**Tests**', ...proof.files.map((f) => `- \`${f}\``));
  if (proof.commands?.length) lines.push('', '**Commands**', fenced(proof.commands.join('\n')));
  if (proof.outputTail) {
    lines.push(
      '',
      proof.verdict === 'pass' && (proof.kind ?? 'behavior') === 'behavior'
        ? '**Output without the fix**'
        : '**Output**',
      fenced(proof.outputTail),
    );
  }
  const summary = lines.join('\n');
  return {
    headSha: proof.headSha,
    conclusion: allows ? 'success' : 'failure',
    title,
    summary: summary.length > SUMMARY_LIMIT ? `${summary.slice(0, SUMMARY_LIMIT)}\n…` : summary,
  };
}
