/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * The re-check of a red base branch (openspec factory-flaky-base-recheck):
 * running its failed checks once more, and what their answer does to the
 * `confirming` incident. `factory-recheck.ts` decides what an answer says.
 */

import type { FactoryIncidentCandidate } from '@funny/shared/contracts/factory';
import type { Result } from 'neverthrow';

import { log } from '../../../lib/logger.js';
import type { CiState, FailingCheck, HostCallError, HostCallErrorKind } from '../host/index.js';
import { closeAsFlaky } from './factory-flaky-tests.js';
import type {
  FactoryIncidentRecord,
  FactoryIncidentsRepository,
  FactoryRecheck,
} from './factory-incidents.js';
import { nextRecheckStep } from './factory-recheck.js';

/** The host names at most this many failed checks: with as many, there may be more. */
const MAX_NAMED_CHECKS = 5;

/** A commit and its checks. */
export interface BaseBranchState {
  sha: string;
  ci: CiState;
}

/** Running the failed checks of a red commit again. */
export interface RecheckHost {
  /** Which of `checks` passed on `sha` in another run of the same workflow; an error reads as none. */
  passedElsewhere(
    sha: string,
    checks: readonly FailingCheck[],
  ): Promise<Result<FailingCheck[], HostCallError>>;
  /** Run the failed jobs again, or why not one of them was. */
  rerun(checks: readonly FailingCheck[]): Promise<Result<void, HostCallError>>;
  /** Record the re-run in the activities of the factory's enabler. */
  record(input: { branch: string; sha: string; checks: string[] }): Promise<void>;
}

export interface BaseRecheckDeps {
  incidents: FactoryIncidentsRepository;
  branchState(ref: string): Promise<Result<BaseBranchState, HostCallErrorKind>>;
  mayWrite(): Promise<boolean>;
  recheck?: RecheckHost;
}

export function createBaseRecheck(input: {
  deps: BaseRecheckDeps;
  factory: { id: string };
  repo: string;
  now: () => number;
  /** Count an event of the factory's integration metric. */
  count: (event: string) => void;
}) {
  const { deps, factory, repo, now, count } = input;

  /** What this tick reads of the failed checks of `incident`, which run again. */
  async function readRecheck(incident: FactoryIncidentRecord, state: BaseBranchState) {
    const { recheck, redSha } = incident;
    const commit = state.sha === redSha ? state.ci : await commitCi(redSha);
    // A row without its re-run cannot be waited for: it is confirmed.
    const step = recheck
      ? nextRecheckStep({ recheck, commitCi: commit, headCi: state.ci, now: now() })
      : { kind: 'confirmed' as const, unanswered: true };
    return { step, commit };
  }

  const commitCi = async (sha: string): Promise<CiState | null> =>
    (await deps.branchState(sha)).map((read) => read.ci).unwrapOr(null);

  /**
   * Act on the answer of the failed checks of `incident`, which run again: the
   * incident confirmed as `open` and the failure to look into, `recovered` when
   * the branch is green, or null when nothing else is to be done now.
   */
  async function settle(
    incident: FactoryIncidentRecord,
    state: BaseBranchState,
    suspectsNow: () => Promise<FactoryIncidentCandidate[]>,
  ): Promise<{ incident: FactoryIncidentRecord; ci: CiState } | 'recovered' | null> {
    const { step, commit } = await readRecheck(incident, state);
    if (step.kind === 'wait') return null;
    if (step.kind === 'recovered') return 'recovered';
    // What follows writes on the repository as this factory's enabler.
    if (!(await deps.mayWrite())) return null;
    if (step.kind === 'confirmed') return confirm(incident, state, step, commit, suspectsNow);
    const closed = await closeAsFlaky(deps.incidents, incident, factory.id, new Date(now()));
    if (closed.isOk() && closed.value) count('incident_recheck_flaky');
    return null;
  }

  /** Failed again on its own commit, or the branch moved on and is red there too. */
  async function confirm(
    incident: FactoryIncidentRecord,
    state: BaseBranchState,
    { unanswered }: { unanswered: boolean },
    commit: CiState | null,
    suspectsNow: () => Promise<FactoryIncidentCandidate[]>,
  ): Promise<{ incident: FactoryIncidentRecord; ci: CiState } | null> {
    const moved =
      unanswered && state.sha !== incident.redSha
        ? { redSha: state.sha, candidates: await suspectsNow() }
        : undefined;
    const confirmed = await deps.incidents.confirm(incident.id, factory.id, moved);
    if (confirmed.isErr() || !confirmed.value) return null;
    count(unanswered ? 'incident_recheck_unanswered' : 'incident_recheck_confirmed');
    return { incident: { ...incident, ...moved }, ci: (moved ? null : commit) ?? state.ci };
  }

  /**
   * What the re-run of a red commit's failed checks needs to be read later, or
   * null when they are not run again: the host cannot, or they already were.
   */
  async function plan(
    baseBranch: string,
    { sha, ci }: BaseBranchState,
  ): Promise<Omit<FactoryRecheck, 'askedAt'> | null> {
    if (!deps.recheck || ci.kind !== 'failing') return null;
    const before = await deps.incidents.wasRechecked(repo, baseBranch, sha);
    if (before.isErr() || before.value) return null;
    const passed = new Set((await deps.recheck.passedElsewhere(sha, ci.checks)).unwrapOr([]));
    const checks = ci.checks.map((check) => ({
      name: check.name,
      url: check.url ?? null,
      failedStep: check.failedStep ?? null,
      failedTests: check.failedTests ?? [],
      passedBefore: passed.has(check),
    }));
    const all = checks.length < MAX_NAMED_CHECKS && checks.every((check) => check.passedBefore);
    return { holds: !all, checks };
  }

  /** Run the failed checks of a `confirming` incident again; refused, it is `open` and false. */
  async function start(incident: FactoryIncidentRecord, ci: CiState): Promise<boolean> {
    if (!deps.recheck || ci.kind !== 'failing') return false;
    const { id: incidentId, baseBranch, redSha } = incident;
    const asked = await deps.recheck.rerun(ci.checks);
    if (asked.isErr()) {
      log.warn('Issue factory could not run the failed checks of a base branch again', {
        namespace: 'factory',
        incidentId,
        repo,
        baseBranch,
        redSha,
        error: asked.error.message,
      });
      const confirmed = await deps.incidents.confirm(incidentId, factory.id);
      // Not moved: closed meanwhile, or not stored. The next tick reads what holds.
      return !(confirmed.isOk() && confirmed.value);
    }
    count('incident_recheck_started');
    const checks = ci.checks.map((check) => check.name);
    log.info('Issue factory runs the failed checks of a red base branch again', {
      namespace: 'factory',
      incidentId,
      repo,
      baseBranch,
      redSha,
      holds: incident.recheck?.holds ?? true,
    });
    await deps.recheck.record({ branch: baseBranch, sha: redSha, checks });
    return true;
  }

  return { plan, start, settle };
}
