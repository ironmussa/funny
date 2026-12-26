/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * The `wait_ci` and `merge` workflow steps of a factory run (change
 * factory-flow-execution, group 2), over the run's pull request
 * (`FactoryPullRequests`). Their results have the shape of
 * `@funny/workflows`' `ActionResult` (`ok`, `output`, `error`, `metadata`), so
 * the factory's server `ActionProvider` (group 3) returns them as they are; a
 * non-ok result is a step error, so the flow's `retry` / `on_error` act on it.
 *
 * - `waitCi` polls until a terminal verdict: green (ok), red or conflicting
 *   (not ok, with the failing checks), or the timeout (not ok). A head commit
 *   with no checks reported is treated as pending for a grace period — a push
 *   registers its checks a moment later, and merging before they appear would
 *   skip the CI — and as green ("no CI") after it.
 *   A look GitHub refused for its rate limit, or did not answer (a 5xx, no
 *   answer), says nothing of the checks: it looks again, until the timeout,
 *   whose reason then names that failure. Any other failed look ends the step.
 * - `merge` merges (or enables auto-merge) only on green checks, and reports
 *   the run merged. Checks still running (pending) are waited for, up to
 *   `MERGE_PENDING_TIMEOUT_MS`, and the merge is tried again: a check that
 *   finishes seconds after the merge's look is not a reason for a person.
 *   Anything else is not ok and leaves the PR alone.
 *   A head with no checks at all gets the same grace period as in `wait_ci`,
 *   then merges as "no CI": the factory's own check and status do not count.
 * - `required_checks` narrows both to the named checks (a named check not
 *   reported yet is pending); `merge` uses the names of the last `wait_ci`,
 *   or the flow's own when none ran in this process (a run resumed after a
 *   restart).
 */

import type { CiState, FailingCheck, MergeMethod } from '@funny/core/github-app';
import { sleep as interruptibleSleep } from '@funny/shared/async';
import {
  CI_BLOCKED_CAUSE_TEXT,
  CI_BLOCKED_REASON,
  CI_COMMIT_CHECKED,
} from '@funny/shared/ci-blocked-cause';

import type {
  FactoryPullRequestError,
  FactoryPullRequestErrorKind,
  FactoryPullRequestRef,
  FactoryPullRequests,
} from './factory-pull-requests.js';

/**
 * What a `wait_ci` / `merge` result says besides its output: the CI verdict
 * and its checks, the merge outcome, or the kind of GitHub error. A type
 * alias, not an interface, so it stays assignable to `ActionResult.metadata`.
 */
export type CiActionMetadata = {
  verdict?: 'green' | 'no-checks' | 'red' | 'conflict' | 'blocked' | 'timeout';
  failingChecks?: FailingCheck[];
  blockedChecks?: FailingCheck[];
  kind?: FactoryPullRequestErrorKind;
  outcome?: 'merged' | 'auto-merge-enabled' | 'not-green' | 'not-mergeable';
  method?: MergeMethod;
  branchDeleted?: boolean;
  ci?: CiState['kind'];
};

/** `ActionResult` of `@funny/workflows` (compared structurally). */
export interface CiActionResult {
  ok: boolean;
  output?: string;
  error?: string;
  metadata?: CiActionMetadata;
}

/** `WaitCiOpts` of `@funny/workflows`. */
export interface WaitCiOptions {
  timeoutMs?: number;
  intervalMs?: number;
  requiredChecks?: string[];
}

/** `MergeOpts` of `@funny/workflows`. */
export interface MergeOptions {
  method?: MergeMethod;
  deleteBranch?: boolean;
  auto?: boolean;
  /** Merge exactly this commit (the proved one). */
  sha?: string;
  /** With `sha`: auto-merge when GitHub holds the proof's check (`FactoryMergeOptions`). */
  autoMergeWhenHeld?: boolean;
  /** With `sha`: auto-merge that exact head without a proof (`FactoryMergeOptions`). */
  autoMergeAtSha?: boolean;
  /** The flow's `wait_ci` settings, for a merge reached without a `wait_ci` in this process. */
  waitCi?: WaitCiOptions;
}

/** How much of each failing check's excerpt the error keeps (its start: the failures; see `excerptOfJobLog`). */
const EXCERPT_CHARS = 4000;
const DEFAULT_CI_TIMEOUT_MS = 60 * 60 * 1000;
const DEFAULT_CI_INTERVAL_MS = 30 * 1000;
/** How long a head commit may report no checks before the repository counts as having no CI. */
export const NO_CHECKS_GRACE_MS = 2 * 60 * 1000;
/** How long `merge` waits for checks still running before it gives up (it holds the repository's merge lane). */
export const MERGE_PENDING_TIMEOUT_MS = 15 * 60 * 1000;
/** How many times `merge` waits for pending checks and tries again. */
const MAX_PENDING_MERGE_ROUNDS = 5;

/** Why the last look at the checks failed, when looking again may work. */
export interface CiUnreadable {
  cause: 'rate-limited' | 'transient';
  /** When GitHub's rate limit resets (ISO time), if it said. */
  resetAt: string | null;
}

export interface FactoryCiActionsDeps {
  prs: FactoryPullRequests;
  /** The run's pull request; read on each call (the flow opens it before these steps). */
  pullRequest: () => FactoryPullRequestRef | null;
  /** Cancels a wait when the run is stopped. */
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  /**
   * Records the run as merged (e.g. `factory_runs.state = 'merged'`). Called
   * only when GitHub merged the PR; with auto-merge enabled it is not merged yet.
   */
  markMerged?: () => Promise<void>;
  /** Each look of `waitCi` that found checks still running, with their names when GitHub gave them. */
  onPending?: (checks: string[]) => Promise<void>;
  /**
   * Each look GitHub refused or failed that will be tried again; null once a
   * later look could be read, or the wait ended.
   */
  onUnreadable?: (failure: CiUnreadable | null) => Promise<void>;
}

/** One wait's limits, and what its looks so far said besides the checks. */
interface CiWait {
  started: number;
  timeoutMs: number;
  intervalMs: number;
  /** When the last look GitHub answered was made; null when it did not answer the last one. */
  readAt: number | null;
  /** Time between looks GitHub answered in a row: what the grace of a head without checks counts. */
  readableMs: number;
  /** Whether GitHub refused or failed the last look (reported with `onUnreadable`). */
  unreadable: boolean;
}

const noPullRequest: CiActionResult = {
  ok: false,
  error: 'The run has no pull request yet: wait_ci and merge need one opened by an earlier step.',
};

/** One failing check as the fix step reads it; null when GitHub gave nothing to show. */
function checkDetail(check: FailingCheck): string | null {
  const lines = [`--- ${check.name} ---`];
  if (check.failedStep) lines.push(`Failed step: ${check.failedStep}`);
  if (check.url) lines.push(`Link: ${check.url}`);
  if (check.excerpt) lines.push(check.excerpt.slice(0, EXCERPT_CHARS));
  return lines.length > 1 ? lines.join('\n') : null;
}

function redResult(ci: Extract<CiState, { kind: 'failing' | 'conflict' }>): CiActionResult {
  if (ci.kind === 'conflict') {
    return {
      ok: false,
      error: 'The pull request conflicts with its base branch.',
      metadata: { verdict: 'conflict' },
    };
  }
  const names = ci.checks.map((check) => check.name).join(', ');
  // The error is what a fix step reads (`LAST_ERROR`): the names (first, as
  // the flow's `should_retry` matches "Failing checks"), the commit checked,
  // then for each check its failed step, its link and the end of its log.
  const commit = ci.sha ? [`${CI_COMMIT_CHECKED} ${ci.sha}`] : [];
  const details = ci.checks.map(checkDetail).filter((detail) => detail !== null);
  return {
    ok: false,
    error: [`Failing checks: ${names}`, ...commit, ...details].join('\n\n'),
    metadata: { verdict: 'red', failingChecks: ci.checks },
  };
}

/**
 * One blocked check in the run's reason. A GitHub limit is named by its stable
 * text (the board labels the card from it) with the check's link, not its log.
 */
function blockedCheckText(check: FailingCheck): string {
  if (!check.cause) return `${check.name} (${check.conclusion}: ${check.excerpt})`;
  const link = check.url ? `, ${check.url}` : '';
  return `${check.name} (${CI_BLOCKED_CAUSE_TEXT[check.cause]}${link})`;
}

/**
 * Checks that could not run: not retried (the flow's fix loop retries only
 * "Failing checks" and conflicts), so the run waits for the member with why.
 */
function blockedResult(ci: Extract<CiState, { kind: 'blocked' }>): CiActionResult {
  const checks = ci.checks.map(blockedCheckText);
  // The commit checked: a retry resumes at CI only while it is still the head.
  const commit = ci.sha ? `\n\n${CI_COMMIT_CHECKED} ${ci.sha}` : '';
  return {
    ok: false,
    error: `${CI_BLOCKED_REASON}: ${checks.join('; ')}${commit}`,
    metadata: { verdict: 'blocked', blockedChecks: ci.checks },
  };
}

const stopped: CiActionResult = { ok: false, error: 'The run was stopped.' };

/** A terminal verdict for one look at the CI, or null while it is still pending. */
function verdictOf(state: CiState, readableMs: number): CiActionResult | null {
  switch (state.kind) {
    case 'green':
      return { ok: true, output: 'green', metadata: { verdict: 'green' } };
    case 'failing':
    case 'conflict':
      return redResult(state);
    case 'blocked':
      return blockedResult(state);
    case 'none':
      return readableMs >= NO_CHECKS_GRACE_MS
        ? { ok: true, output: 'no-checks', metadata: { verdict: 'no-checks' } }
        : null;
    default:
      return null;
  }
}

/** The failure of a look that may work later, or null when looking again does not help. */
function unreadableOf(error: FactoryPullRequestError): CiUnreadable | null {
  if (error.failure !== 'rate-limited' && error.failure !== 'transient') return null;
  return { cause: error.failure, resetAt: error.resetAt ?? null };
}

/** GitHub's words for a permission the App does not have ("Resource not accessible by integration"). */
const MISSING_PERMISSION = /not accessible by|permission/i;

/** A failed look that ends the step: GitHub's refusal with its own explanation, and what to do. */
function refusedResult(error: FactoryPullRequestError, repo: string): CiActionResult {
  // After a space: `scripts/factory-failures.ts` groups by the route in the message.
  const said = error.detail ? ` (GitHub: ${error.detail})` : '';
  const advice =
    error.failure === 'forbidden' && MISSING_PERMISSION.test(error.detail ?? '')
      ? `. Check the GitHub App's permissions on ${repo}, and that its installation accepted them.`
      : '';
  return {
    ok: false,
    error: `${error.message}${said}${advice}`,
    metadata: { kind: error.kind },
  };
}

/**
 * The end of a wait whose last looks could not be read. It carries no verdict:
 * it says nothing of the code, so it is neither a CI round nor a CI gate's decision.
 */
function unreadResult(error: FactoryPullRequestError, timeoutMs: number): CiActionResult {
  const within = `within ${Math.round(timeoutMs / 1000)} s`;
  const resets = error.resetAt
    ? `; it resets at ${error.resetAt.slice(0, 16).replace('T', ' ')} UTC`
    : '';
  return {
    ok: false,
    error:
      error.failure === 'rate-limited'
        ? `GitHub's API rate limit kept the checks from being read ${within}${resets}.`
        : `GitHub did not let the checks be read ${within}: ${error.message}`,
    metadata: { kind: error.kind },
  };
}

/** The timeout verdict once the next look would land past `timeoutMs`, else null. */
function timedOut(nextLookMs: number, timeoutMs: number): CiActionResult | null {
  if (nextLookMs <= timeoutMs) return null;
  return {
    ok: false,
    error: `The checks did not finish within ${Math.round(timeoutMs / 1000)} s.`,
    metadata: { verdict: 'timeout' },
  };
}

export function createFactoryCiActions(deps: FactoryCiActionsDeps) {
  const sleep = deps.sleep ?? interruptibleSleep;
  const now = deps.now ?? Date.now;

  /** The checks the last `wait_ci` waited on; `merge` holds the PR to the same ones. */
  let required: readonly string[] | undefined;
  /** The last `wait_ci`'s polling interval; `merge` looks at pending checks as often. */
  let interval = DEFAULT_CI_INTERVAL_MS;

  /** Whether `required` and `interval` are a `wait_ci`'s, and not only their defaults. */
  let waited = false;

  function holdTo(options: WaitCiOptions): void {
    required = options.requiredChecks?.length ? options.requiredChecks : undefined;
    interval = options.intervalMs ?? DEFAULT_CI_INTERVAL_MS;
    waited = true;
  }

  async function waitCi(options: WaitCiOptions = {}): Promise<CiActionResult> {
    holdTo(options);
    const pr = deps.pullRequest();
    if (!pr) return noPullRequest;
    return poll(
      pr,
      options.timeoutMs ?? DEFAULT_CI_TIMEOUT_MS,
      options.intervalMs ?? DEFAULT_CI_INTERVAL_MS,
    );
  }

  /** Look at the CI every `intervalMs` until a verdict, the timeout or a stop. */
  async function poll(
    pr: FactoryPullRequestRef,
    timeoutMs: number,
    intervalMs: number,
  ): Promise<CiActionResult> {
    const wait: CiWait = {
      started: now(),
      timeoutMs,
      intervalMs,
      readAt: null,
      readableMs: 0,
      unreadable: false,
    };
    try {
      for (;;) {
        if (deps.signal?.aborted) return stopped;
        const verdict = await lookOnce(pr, wait);
        if (verdict) return verdict;
        const slept = await sleep(intervalMs, deps.signal).then(
          () => true,
          () => false,
        );
        if (!slept) return stopped;
      }
    } finally {
      await cleared(wait);
    }
  }

  /** The wait is no longer held by a failed read, if it was. */
  async function cleared(wait: CiWait): Promise<void> {
    if (!wait.unreadable) return;
    wait.unreadable = false;
    await deps.onUnreadable?.(null);
  }

  /** One look: an error, a terminal verdict, the timeout, or null to keep waiting. */
  async function lookOnce(pr: FactoryPullRequestRef, wait: CiWait): Promise<CiActionResult | null> {
    const at = now();
    const nextLookMs = at - wait.started + wait.intervalMs;
    const ci = await deps.prs.ciState(pr, required);
    if (ci.isErr()) return lookFailed(pr, wait, ci.error, nextLookMs);
    await cleared(wait);
    // Only time GitHub could be read counts as a head without checks: an
    // outage must not make a pull request look like one without CI.
    if (wait.readAt !== null) wait.readableMs += at - wait.readAt;
    wait.readAt = at;
    if (ci.value.kind === 'pending') await deps.onPending?.(ci.value.checks ?? []);
    return verdictOf(ci.value, wait.readableMs) ?? timedOut(nextLookMs, wait.timeoutMs);
  }

  /** A look GitHub refused or failed: null to look again, else the step's end. */
  async function lookFailed(
    pr: FactoryPullRequestRef,
    wait: CiWait,
    error: FactoryPullRequestError,
    nextLookMs: number,
  ): Promise<CiActionResult | null> {
    const unreadable = unreadableOf(error);
    if (!unreadable) return refusedResult(error, pr.repo);
    if (nextLookMs > wait.timeoutMs) return unreadResult(error, wait.timeoutMs);
    wait.unreadable = true;
    wait.readAt = null;
    await deps.onUnreadable?.(unreadable);
    return null;
  }

  /**
   * Merge on green. Checks still running are waited for and the merge tried
   * again, within `MERGE_PENDING_TIMEOUT_MS` and `MAX_PENDING_MERGE_ROUNDS`;
   * checks that turn red while waited for end the step with their failure.
   */
  async function merge(options: MergeOptions = {}): Promise<CiActionResult> {
    const pr = deps.pullRequest();
    if (!pr) return noPullRequest;
    if (!waited && options.waitCi) holdTo(options.waitCi);
    const started = now();
    let noChecks = false;
    for (let round = 1; ; round++) {
      const result = await mergeOnce(pr, options, noChecks);
      const ci = result.metadata?.ci;
      if (ci !== 'pending' && ci !== 'none') return result;
      const waitedFor = await waitForPending(pr, result, started, round);
      if (waitedFor.kind === 'ended') return waitedFor.result;
      noChecks = waitedFor.noChecks;
    }
  }

  /**
   * Wait for the checks a merge found still running, or not reported yet:
   * try the merge again (`noChecks`: the head reported none for the grace
   * period), or the step's end (checks failed, or waited too long).
   */
  async function waitForPending(
    pr: FactoryPullRequestRef,
    pending: CiActionResult,
    started: number,
    round: number,
  ): Promise<{ kind: 'again'; noChecks: boolean } | { kind: 'ended'; result: CiActionResult }> {
    const remaining = MERGE_PENDING_TIMEOUT_MS - (now() - started);
    if (remaining <= 0 || round >= MAX_PENDING_MERGE_ROUNDS) {
      const minutes = Math.round((now() - started) / 60_000);
      return {
        kind: 'ended',
        result: {
          ...pending,
          error: `Not merged: the checks were still running after ${minutes} min of waiting (pending).`,
        },
      };
    }
    const settled = await poll(pr, remaining, interval);
    // The wait's own timeout: the next round reports it as checks still running.
    if (settled.ok || settled.metadata?.verdict === 'timeout') {
      return { kind: 'again', noChecks: settled.metadata?.verdict === 'no-checks' };
    }
    return { kind: 'ended', result: settled };
  }

  async function mergeOnce(
    pr: FactoryPullRequestRef,
    options: MergeOptions,
    allowNoChecks: boolean,
  ): Promise<CiActionResult> {
    const merged = await deps.prs.merge(pr, {
      method: options.method,
      deleteBranch: options.deleteBranch,
      requiredChecks: required,
      sha: options.sha,
      autoMergeWhenHeld: options.autoMergeWhenHeld,
      autoMergeAtSha: options.autoMergeAtSha,
      allowNoChecks: allowNoChecks || undefined,
      signal: deps.signal,
    });
    if (merged.isErr()) {
      return { ok: false, error: merged.error.message, metadata: { kind: merged.error.kind } };
    }
    const outcome = merged.value;
    switch (outcome.kind) {
      case 'merged':
        await deps.markMerged?.();
        return {
          ok: true,
          output: 'merged',
          metadata: {
            outcome: 'merged',
            method: outcome.method,
            branchDeleted: outcome.branchDeleted,
          },
        };
      case 'auto-merge-enabled':
        return {
          ok: true,
          output: 'auto-merge-enabled',
          metadata: { outcome: 'auto-merge-enabled', method: outcome.method },
        };
      case 'not-green':
        return {
          ok: false,
          error: `Not merged: the checks are not green (${outcome.ci.kind}).`,
          metadata: { outcome: 'not-green', ci: outcome.ci.kind },
        };
      default:
        return {
          ok: false,
          error: `Not merged: ${outcome.reason}`,
          metadata: { outcome: 'not-mergeable' },
        };
    }
  }

  return { waitCi, merge };
}
