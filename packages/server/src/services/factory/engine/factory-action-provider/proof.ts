/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * The regression proof of the factory's `ActionProvider`: run on the runner,
 * published as a check, held for the commit it proved, and carried to a
 * commit that only merges the base into it.
 */

import { sleep as interruptibleSleep } from '@funny/shared/async';
import {
  FACTORY_RUN_REASON_TEXT,
  proofLetsMerge,
  type FactoryChangeKind,
} from '@funny/shared/contracts/factory';
import type { ActionResult, RegressionProofOpts } from '@funny/workflows/compiler';

import { log } from '../../../../lib/logger.js';
import { metric } from '../../../../lib/telemetry.js';
import { proofCheck, type createMergeLane } from '../../landing/index.js';
import {
  proofAllowsMerge,
  PROOF_POLL_MS,
  proofCheckOf,
  proofNotRepeated,
  proofRecordOf,
  proveOnRunner,
  regressionTestRequired,
  withRefusal,
  type ProofResultBody,
  type ProofRun,
} from '../../proof/index.js';
import type { RegressionProofRecord } from '../../runs/index.js';
import { proofPlanOf, type ProofPlan } from '../../test-guard/index.js';
import type { StepCapabilities } from '../factory-step-capabilities/index.js';
import type { ActionCore } from './core.js';
import {
  heldProofRecord,
  proofFailed,
  proofUnavailable,
  type FailedProof,
  type HeldProof,
} from './shared.js';

/** What the proof gate reads of the rest of the provider. */
interface ProofGateLinks {
  lane: Pick<ReturnType<typeof createMergeLane>, 'isBaseMergeOf'>;
}

/** The run's regression proof: run, reused, held for a commit, carried. */
/** The capabilities the proof takes (openspec factory-step-capabilities, D3). */
export type ProofCapabilities = Pick<
  StepCapabilities,
  'record' | 'threads' | 'issue' | 'pullRequest' | 'gates'
>;

/** Why a verdict does not let the run merge, and whether the agent can fix it. */
interface ProofRefusal {
  why: string;
  fixable: boolean;
}

function refusalOf(result: ProofResultBody, finding: string, refusal: string | null): ProofRefusal {
  if (result.verdict === 'skipped') {
    const missing = 'no regression test was added, but this issue needs one.';
    return { why: refusal ? `${missing} ${refusal}` : missing, fixable: true };
  }
  // Only a test the agent can fix is its to retry; an environment failure is not.
  return { why: finding, fixable: result.failureKind === 'test' };
}

/** What the gate decided for a verdict. A proof on the head alone shows less: its reason is its kind. */
const proofDecision = (result: ProofResultBody, headSha: string, allowsMerge: boolean) => ({
  gate: 'regression_proof' as const,
  headSha: headSha || null,
  outcome: allowsMerge ? ('pass' as const) : ('fail' as const),
  reason: !allowsMerge || result.kind === 'behavior' ? result.verdict : result.kind,
});

/** A plan, with the kind of change the run was taken as when it was made. */
type ClaimedPlan = ProofPlan & { claimed: FactoryChangeKind };

/** The kind of change a stored proof proved; one from before kinds proved a behavior. */
const proofKind = (proof: Pick<RegressionProofRecord, 'kind'>): FactoryChangeKind =>
  proof.kind ?? 'behavior';

/** The ways a proof that did not run leaves its run for a person: nothing was proved, so nothing merges. */
function createProofHolds(
  { state, count, signal }: ActionCore,
  run: ProofCapabilities['record'],
  headSha: () => Promise<string | null>,
) {
  async function hold(
    kind: 'proof-impossible' | 'proof-runner-offline',
    error: string,
  ): Promise<ActionResult> {
    const reason = FACTORY_RUN_REASON_TEXT[kind];
    await run.write({ state: 'waiting_human', failureReason: reason });
    await count(state.metrics, { event: `regression_${kind.replaceAll('-', '_')}` });
    await run.gates.decided({
      gate: 'regression_proof',
      headSha: await headSha(),
      outcome: 'hold',
      reason,
    });
    return { ok: false, error, metadata: { outcome: 'held', reason } };
  }

  return {
    /**
     * Only tests changed for a change of behavior: they cannot fail on the base,
     * where the proof copies them, so no agent can fix it. The run waits for a
     * person, who may say it is a change to tests only.
     */
    impossible: (plan: ProofPlan) =>
      hold(
        'proof-impossible',
        [
          'Only tests changed, so they cannot fail without the change and no regression proof was run.',
          plan.refusal,
        ]
          .filter(Boolean)
          .join(' '),
      ),
    /**
     * A proof with no verdict. A runner that was offline past the grace parks the
     * run: waiting on would hold the merge lane. A stopped run is not parked: it
     * ended, or a restarted server resumes it.
     */
    unavailable: async ({ why, runnerOffline }: Extract<ProofRun, { kind: 'unavailable' }>) =>
      runnerOffline && !signal.aborted
        ? hold(
            'proof-runner-offline',
            `Regression proof unavailable: the runner was offline (${why}). Nothing is wrong with the change: retry the run once the runner is online.`,
          )
        : proofUnavailable(why),
  };
}

export function createProofGate(core: ActionCore, caps: ProofCapabilities, links: ProofGateLinks) {
  const { scope, threadIds, state, count, signal } = core;
  const { record: run, threads, issue, gates } = caps;
  const { port } = caps.pullRequest;
  const pullRequest = () => caps.pullRequest.ref();
  const { lane } = links;
  /** The issue's labels as last read: read again before a commit is not proved again. */
  let labels = issue.labels;
  const holds = createProofHolds(core, run, pullHeadSha);
  /** Run the proof on the runner, record and publish it, and map its verdict to the step's result. */
  async function runRegressionProof(opts: RegressionProofOpts): Promise<ActionResult> {
    const proof = threads.proof;
    if (!proof) return proofUnavailable('the proof service is not configured.');
    const threadId = threadIds[0];
    if (!threadId) return proofUnavailable('no implementing thread.');
    const plan = await planProof(opts);
    const reused = await reusedProof(regressionTestRequired(opts, labels), plan);
    if (reused) return reused;
    if (plan.impossible) return holds.impossible(plan);
    const failed = state.failedProof;
    if (failed && (await sameAsFailed(failed, plan, opts, proof.pollMs)))
      return notRepeated(failed);
    const proved = await proveOnRunner(proof, threadId, opts, signal, { kind: plan.kind });
    if (proved.kind === 'unavailable') {
      state.failedProof = null;
      return holds.unavailable(proved);
    }
    return proofVerdict(proved.result, regressionTestRequired(opts, labels), plan);
  }

  /** Whether the agent had a turn since `failed`. */
  const triedSince = (failed: FailedProof | null) =>
    failed !== null && state.agentTurns.count > failed.turn;

  /**
   * Whether a proof now would only repeat `failed`: the agent had its turn, the
   * pull request's head is still that commit, and neither the kind of change
   * nor what the issue's labels ask for changed. Kept in memory: a member's
   * retry, or a restarted server, proves the commit again.
   */
  async function sameAsFailed(
    failed: FailedProof,
    plan: ClaimedPlan,
    opts: RegressionProofOpts,
    lookAgainMs = PROOF_POLL_MS,
  ): Promise<boolean> {
    const { headSha } = failed.record;
    if (!headSha || !triedSince(failed) || plan.claimed !== failed.claimed) return false;
    labels = (await issue.currentLabels()) ?? labels;
    if (regressionTestRequired(opts, labels) !== failed.testRequired) return false;
    if ((await pullHeadSha()) !== headSha) return false;
    // GitHub may show a push a moment late, and this look would park the run.
    await interruptibleSleep(lookAgainMs, signal).catch(() => undefined);
    return (await pullHeadSha()) === headSha;
  }

  /** The agent left the failed commit as it was: a person decides, no second proof is run. */
  async function notRepeated(failed: FailedProof): Promise<ActionResult> {
    const { record } = failed;
    await count(state.metrics, { event: 'regression_proof_not_repeated' });
    return {
      ok: false,
      error: proofNotRepeated(record.headSha, failed.why, state.agentTurns.lastMessage),
      metadata: { ...record },
    };
  }

  /**
   * Whether the kind a proof was made for still holds. A proof of a behavior
   * always does: it shows the most.
   */
  async function kindHolds(
    proof: RegressionProofRecord,
    opts: RegressionProofOpts,
  ): Promise<boolean> {
    const kind = proofKind(proof);
    return kind === 'behavior' || (await planProof(opts)).kind === kind;
  }

  /** What to prove of the pull request as it is now: its kind of change, checked against its files. */
  async function planProof(opts: RegressionProofOpts): Promise<ClaimedPlan> {
    const pr = pullRequest();
    const files = pr ? await port.changedFiles(pr) : null;
    const claimed = await gates.changeKind();
    return { ...proofPlanOf(claimed, opts, files?.isOk() ? files.value : null), claimed };
  }

  /** The pull request's head commit now; null when there is no pull request or it cannot be read. */
  async function pullHeadSha(): Promise<string | null> {
    const pr = pullRequest();
    if (!pr) return null;
    const head = await port.pullHead(pr);
    return head.isOk() ? head.value.sha : null;
  }

  /**
   * The passing proof the run already has of the pull request's head, held
   * again instead of proving the same commit twice: a commit's tests give the
   * same verdict, and a retry or a merge approval reruns the step on a head
   * that did not change. Only for the kind it proved: tests that passed on the
   * head alone are no proof of a change of behavior. Null when there is none,
   * so the proof runs.
   */
  async function reusedProof(testRequired: boolean, plan: ProofPlan): Promise<ActionResult | null> {
    const held = heldProofRecord(
      state.lastProof?.record ?? run.stored.regressionProof,
      testRequired,
    );
    if (!held || proofKind(held) !== plan.kind || (await pullHeadSha()) !== held.headSha)
      return null;
    // The issue's labels may have changed since it was recorded: say what holds now.
    const finding = withRefusal(held.finding, plan.refusal);
    const record = { ...held, finding, allowsMerge: true };
    if (!proofLetsMerge(held) || finding !== held.finding)
      await run.write({ regressionProof: record });
    state.lastProof = {
      record,
      testRequired,
      ok: true,
      checkPublished: record.checkPublished === true,
    };
    // The check may not have reached GitHub the first time: auto-merge needs it.
    await checkOnGithub(state.lastProof);
    await count(state.metrics, { event: 'regression_proof_reused' });
    await run.gates.decided({
      gate: 'regression_proof',
      headSha: held.headSha,
      outcome: 'waived',
      reason: 'reused',
    });
    return {
      ok: true,
      output: record.verdict,
      metadata: { ...state.lastProof.record, reused: true },
    };
  }

  /**
   * Publish the proof as the `funny/regression-proof` check on its commit.
   * Best effort: a failure is logged and counted, and only means the factory
   * will not enable auto-merge on this commit.
   */
  async function publishCheck(proof: RegressionProofRecord, testRequired: boolean) {
    const pr = pullRequest();
    if (!pr || !proof.headSha) return false;
    const published = await port.publishProofCheck(pr, proofCheckOf(proof, testRequired));
    if (published.isOk()) return true;
    log.warn('Issue factory could not publish the regression proof check', {
      namespace: 'factory',
      runId: scope.runId,
      headSha: proof.headSha,
      error: published.error.message,
    });
    metric('factory.integration_event', 1, {
      unit: '1',
      type: 'sum',
      attributes: { event: 'regression_proof_check_unpublished', repo: scope.repo },
    });
    return false;
  }

  /** Publish the runner's verdict, record it on the run, and map it to the step's result. */
  async function proofVerdict(
    result: ProofResultBody,
    testRequired: boolean,
    { refusal, claimed }: ClaimedPlan,
  ): Promise<ActionResult> {
    const agentTried = triedSince(state.failedProof);
    state.failedProof = null;
    const proved = proofRecordOf(result, refusal);
    const checkPublished = await publishCheck(proved, testRequired);
    const allowsMerge = proofAllowsMerge(result, testRequired);
    const proofRecord: RegressionProofRecord = { ...proved, checkPublished, allowsMerge };
    if (agentTried && !allowsMerge) proofRecord.agentTried = true;
    await run.write({ regressionProof: proofRecord });
    // What the merge gate holds: only a proof that names its commit.
    if (proofRecord.headSha) {
      state.lastProof = {
        record: proofRecord,
        testRequired,
        ok: allowsMerge,
        checkPublished,
      };
    }

    await run.gates.decided(proofDecision(result, proofRecord.headSha, allowsMerge));
    if (allowsMerge) {
      const event =
        result.verdict === 'pass' ? 'regression_proof_pass' : 'regression_proof_skipped';
      await count(state.metrics, { event });
      return { ok: true, output: result.verdict, metadata: { ...proofRecord } };
    }
    return proofRefused(result, proofRecord, {
      ...refusalOf(result, proved.finding ?? 'failed', refusal),
      testRequired,
      claimed,
    });
  }

  /** Record a verdict that does not let the run merge; one the agent can fix is kept for its next turn. */
  async function proofRefused(
    result: ProofResultBody,
    record: RegressionProofRecord,
    {
      why,
      fixable,
      ...asked
    }: ProofRefusal & { testRequired: boolean; claimed: FactoryChangeKind },
  ): Promise<ActionResult> {
    await count(state.metrics, { event: 'regression_proof_fail' });
    const metadata = { ...record };
    if (!fixable) return { ...proofUnavailable(why), metadata };
    state.failedProof = { record, why, ...asked, turn: state.agentTurns.count };
    return { ...proofFailed(why), metadata };
  }

  /** Whether `last` lets `sha` merge, for the kind of change it is now: a member may have corrected it. */
  const provesHead = async (
    sha: string,
    last: RegressionProofRecord | undefined,
    config: RegressionProofOpts,
  ): Promise<boolean> => !proofCheck(sha, last) && (!last || (await kindHolds(last, config)));

  /**
   * The passing proof of `sha`: the last one when it is of that commit and
   * passed, else a proof run now. Otherwise the result the merge step ends with.
   */
  async function proofOfHead(
    config: RegressionProofOpts,
    sha: string,
  ): Promise<{ held: HeldProof } | { refused: ActionResult }> {
    // The merge gate's proof check: not ready until a proof of `sha` lets it merge.
    if (!(await provesHead(sha, state.lastProof?.record, config))) {
      const proved = await runRegressionProof(config);
      if (!proved.ok) return { refused: proved };
    }
    // The proof ran in the implementer's checkout, which stays at the commit it
    // pushed: a head that only merged the base into that commit holds its proof
    // (a run resumed after the merge lane updated the branch).
    const provedSha = state.lastProof?.record.headSha;
    if (provedSha && provedSha !== sha && (await lane.isBaseMergeOf(provedSha, sha))) {
      await carryProof(provedSha, sha);
    }
    if (state.lastProof?.record.headSha !== sha) {
      return {
        refused: {
          ok: false,
          error: `Regression proof unavailable: the pull request head ${sha} is not the proved commit ${state.lastProof?.record.headSha ?? '(none)'}.`,
        },
      };
    }
    return { held: state.lastProof };
  }

  /**
   * The passing proof of `from` holds for `to`: the merge lane made `to` by
   * merging only the base branch into `from`, and its checks passed there. The
   * proof's tests ran on the implementing agent's worktree, which stays at
   * `from`, so proving `to` again would only prove `from` once more.
   */
  async function carryProof(from: string, to: string): Promise<void> {
    if (!state.lastProof?.ok || state.lastProof.record.headSha !== from) return;
    const record: RegressionProofRecord = {
      ...state.lastProof.record,
      headSha: to,
      carriedFrom: state.lastProof.record.carriedFrom ?? from,
      checkPublished: false,
    };
    state.lastProof = { ...state.lastProof, record, checkPublished: false };
    await run.write({ regressionProof: record });
    await count(state.metrics, { event: 'regression_proof_carried' });
    await run.gates.decided({
      gate: 'regression_proof',
      headSha: to,
      outcome: 'waived',
      reason: 'carried',
    });
  }

  /** Whether the proof's check is on GitHub, publishing it now when an earlier try failed. */
  async function checkOnGithub(proof: HeldProof): Promise<boolean> {
    if (proof.checkPublished) return true;
    const published = await publishCheck(proof.record, proof.testRequired);
    if (!published) return false;
    proof.checkPublished = true;
    proof.record = { ...proof.record, checkPublished: true };
    await run.write({ regressionProof: proof.record });
    return true;
  }

  return { runRegressionProof, proofOfHead, carryProof, checkOnGithub };
}
