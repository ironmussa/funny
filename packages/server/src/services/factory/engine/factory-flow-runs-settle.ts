/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * How a flow run's end is written to its row (see `factory-flow-runs.ts`):
 * parked for the member, failed, done, or dropped when no agent ever ran, and
 * the member told when the run waits for them.
 */

import { errorMessage } from '@funny/shared/errors';
import type { RegressionProofOpts } from '@funny/workflows/compiler';

import { log } from '../../../lib/logger.js';
import { sendPush } from '../../web-push.js';
import {
  formatFactoryFlowProblems,
  validateFlowForIssuelessRun,
  type FactoryFlow,
  type FactoryFlowError,
} from '../flow/index.js';
import { withProofChoices } from '../proof/index.js';
import { HIGH_RISK_HOLD, threadsOf, type UpdateRunInput } from '../runs/index.js';
import {
  failureReason,
  flowOf,
  subjectOf,
  wasReopened,
  type FactoryFlowRunsDeps,
  type FactoryRunJob,
} from './factory-flow-runs-support.js';
import {
  flowEndLog,
  settlementOf,
  type SettleFacts,
  type Settlement,
} from './factory-run-settlement.js';

/** How a flow run's progress and end are written, for one `createFactoryFlowRuns`. */
export type RunSettlement = ReturnType<typeof createRunSettlement>;

/** The writes of a flow run's end, over the runs repository and the host's ports. */
export function createRunSettlement(deps: FactoryFlowRunsDeps) {
  /**
   * `runs.updateInFlight`, with a state the run's stored state does not lead
   * to (`FLOW_TRANSITIONS`) logged: nothing was written, the flow goes on.
   */
  const updateInFlight = (runId: string, input: UpdateRunInput) =>
    deps.runs.updateInFlight(runId, input).mapErr((error) => {
      if (error.kind !== 'illegal-transition') return error;
      const details = { namespace: 'factory', runId, from: error.from, to: error.to };
      // A resumed run replays its triage decision: past triage, it stays where it is.
      if (error.to === 'triaging') log.debug('Issue factory run kept past triage', details);
      else log.warn('Issue factory flow wrote a state its run does not lead to', details);
      return error;
    });

  /** A run whose flow could not be loaded: dropped when it never ran, failed when invalid. */
  async function flowUnavailable(job: FactoryRunJob, error: FactoryFlowError): Promise<void> {
    log.warn('Issue factory flow could not be loaded', {
      namespace: 'factory',
      factoryId: job.factory.id,
      runId: job.run.id,
      flow: flowOf(job),
      kind: error.kind,
      error: error.message,
    });
    await deps.reportBlocked?.(
      job.factory.id,
      `The flow "${flowOf(job)}" could not be loaded: ${error.message}`,
    );
    if (error.kind === 'invalid') {
      await updateInFlight(job.run.id, {
        state: 'failed',
        currentStep: null,
        failureReason: `The flow "${flowOf(job)}" could not be loaded: ${error.message}`,
      });
    } else if (job.run.threadIds.length === 0 && !wasReopened(job)) {
      // A run that never ran is dropped (a sent one goes back in line); a
      // retried one stays queued for a later tick.
      await forgetUnstarted(job);
    }
  }

  /** A run that never started an agent: a sent issue goes back in line, a label run is dropped. */
  async function forgetUnstarted(job: FactoryRunJob): Promise<void> {
    // What a person sent or started waits in line; a labelled issue is found
    // again, and a scheduled occurrence that could not start is not run late.
    if (job.run.source === 'manual' || job.run.source === 'run_now') {
      await deps.runs.requeue(job.run.id);
    } else await deps.runs.remove(job.run.id);
  }

  const notify = deps.notify ?? sendPush;

  /**
   * Tell the enabler their run waits for them; best-effort. `heldFor` is the
   * reason the run is held with: a merge that waits for an approval says so.
   * The link opens the run on the factory board, where it is approved or retried.
   */
  async function noticeWaiting(
    job: FactoryRunJob,
    why: string,
    heldFor: string | null = null,
  ): Promise<void> {
    const approval = heldFor === HIGH_RISK_HOLD;
    // Without the flow's own prefix (`merge[merge] failed:`): a phone shows two lines.
    const said = approval ? why.replace(/^.*?(?=the change is high risk)/i, '') : why;
    await notify(job.factory.userId, {
      title: `${subjectOf(job)} ${approval ? 'waits for your approval to merge' : 'needs you'}`,
      body: said.length > 200 ? `${said.slice(0, 199)}…` : said,
      url: `/factory?projects=${job.factory.projectId}&run=${job.run.id}`,
      tag: `factory-run-${job.run.id}`,
    }).catch((cause: unknown) =>
      log.warn('Issue factory notification failed', {
        namespace: 'factory',
        runId: job.run.id,
        error: errorMessage(cause),
      }),
    );
  }

  /**
   * Leave the run for the member — completed without a merge, or failed (at
   * `failedStep`) with its pull request open — and tell them.
   */
  async function park(job: FactoryRunJob, failedStep: string | null, error?: string) {
    const parked = await updateInFlight(job.run.id, {
      state: 'waiting_human',
      currentStep: failedStep,
      failureReason: failedStep ? failureReason(error) : null,
    });
    if (parked.isErr() || !parked.value) return;
    const why = failedStep
      ? `The ${failedStep} step failed: ${error ?? ''}`.trim()
      : 'Its pull request is ready.';
    await noticeWaiting(job, why);
  }

  /** A run whose agent never started (e.g. the runner is offline): not an attempt, but say why. */
  async function dropUnstarted(job: FactoryRunJob, error?: string): Promise<void> {
    await forgetUnstarted(job);
    await deps.reportBlocked?.(
      job.factory.id,
      `${subjectOf(job)} could not start: ${error ?? 'unknown error'}`,
    );
  }

  /**
   * The run merged: clean its threads' worktrees up and close the pull
   * requests it superseded, without holding the flow.
   */
  function cleanUpMerged(job: FactoryRunJob): void {
    if (deps.closeSuperseded) void deps.closeSuperseded(job.run.id, job.repo);
    if (!deps.cleanupMerged) return;
    const cleanup = deps.cleanupMerged;
    void deps.runs.get(job.run.id).match(
      (run) => cleanup(job.factory.userId, threadsOf(run ?? job.run)),
      () => cleanup(job.factory.userId, threadsOf(job.run)),
    );
  }

  /** Perform the end `settlementOf` named for the run. */
  async function perform(
    job: FactoryRunJob,
    settlement: Settlement,
    step: string | null,
    error: string | undefined,
    /** The reason the run is stored as held with. */
    heldFor: string | null,
  ): Promise<void> {
    const { run } = job;
    switch (settlement.kind) {
      case 'none':
        return;
      case 'dropped-unstarted':
        return dropUnstarted(job, error);
      case 'parked-by-step':
        await updateInFlight(run.id, { currentStep: step });
        await noticeWaiting(job, error ?? 'It waits for you.', heldFor);
        return;
      case 'parked-at-step':
        return park(job, step, error);
      case 'failed':
        await updateInFlight(run.id, {
          state: 'failed',
          currentStep: step,
          failureReason: failureReason(error),
        });
        return;
      case 'done':
        await updateInFlight(run.id, { state: 'done', currentStep: null });
        return;
      case 'parked-ready':
        return park(job, null, error);
    }
  }

  /**
   * Record the flow's end in the run (see the module comment of
   * `factory-flow-runs.ts`), decided from the run as stored now: a write a
   * step attempted that did not take effect changes nothing. `step` is the
   * node the flow last entered.
   */
  async function settle(
    job: FactoryRunJob,
    result: SettleFacts['result'],
    step: string | null,
    error?: string,
    /** The flow's proof step: what a member can do about a proof it stopped at. */
    proof?: RegressionProofOpts,
  ): Promise<void> {
    if (result === 'cancelled') return;
    const details = {
      namespace: 'factory',
      factoryId: job.factory.id,
      runId: job.run.id,
      issue: job.run.issueNumber,
      outcome: result,
    };
    const stored = await deps.runs.get(job.run.id);
    if (stored.isErr()) {
      // Written nothing: the run stays as stored, and a restart resumes it.
      log.error('Issue factory run end could not read the run', {
        ...details,
        error,
        readError: stored.error.message,
      });
      return;
    }
    const run = stored.value;
    const settlement: Settlement = run
      ? settlementOf({
          result,
          state: run.state,
          hasIssue: job.issue !== null,
          prOpen: run.prUrl !== null,
          agentsRan: run.threadIds.length > 0 || wasReopened(job),
        })
      : { kind: 'none' };
    const tried = run?.regressionProof?.agentTried === true;
    await perform(
      job,
      settlement,
      step,
      withProofChoices(error, tried, proof),
      run?.failureReason ?? null,
    );
    const end = flowEndLog(result, settlement.kind, error);
    log[end.level](end.message, {
      ...details,
      ...end.fields,
      state: run?.state ?? null,
      settlement: settlement.kind,
    });
  }

  /**
   * Fail a run without an issue whose flow cannot run that way, before any
   * thread. The flow is read again for every run: it may have gained an
   * issue-only step or a required input since its trigger was saved.
   */
  async function refusedWithoutIssue(job: FactoryRunJob, flow: FactoryFlow): Promise<boolean> {
    if (job.issue !== null) return false;
    const problems = validateFlowForIssuelessRun(flow.workflow, Object.keys(job.run.inputs));
    if (problems.length === 0) return false;
    await updateInFlight(job.run.id, {
      state: 'failed',
      currentStep: null,
      failureReason: formatFactoryFlowProblems(`The flow "${flowOf(job)}"`, problems),
    });
    return true;
  }

  return { updateInFlight, flowUnavailable, cleanUpMerged, settle, refusedWithoutIssue };
}
