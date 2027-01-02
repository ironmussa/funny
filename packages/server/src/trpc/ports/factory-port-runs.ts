/**
 * The run and approval-request methods of the `factory` tRPC port
 * (`factory.ts`), and a member's or an agent's control over one run.
 */

import { failure, type ApiFailure, type FactoryPort } from '@funny/api';
import { reviewAllowsMerge, type FactoryRun } from '@funny/shared/contracts/factory';
import type { FactoryDefinableField } from '@funny/shared/contracts/factory-definition';
import type { FactoryOutcomePeriod } from '@funny/shared/contracts/factory-outcome-periods';
import type { FactoryOutcomesSelection } from '@funny/shared/contracts/factory-outcomes';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { audit } from '../../lib/audit.js';
import { log } from '../../lib/logger.js';
import { isNumber } from '../../lib/value-guards.js';
import {
  recordServerActivity,
  type ServerActivityOutcome,
} from '../../services/activities/server-activities.js';
import {
  publicApprovalRequest,
  withRunOffersAndWaits,
  withRunsOffersAndWaits,
  type FactoryRunOffers,
} from '../../services/factory/engine/index.js';
import {
  readFactoryOutcomes,
  readFactoryOutcomeSeries,
} from '../../services/factory/outcomes/index.js';
import { publicIncident } from '../../services/factory/roles/index.js';
import { factoryRunLabel, type FactoryRunView } from '../../services/factory/runs/index.js';
import { withStageAgentViews } from '../../services/factory/settings/index.js';
import { withLaneConflicts } from './factory-port-lanes.js';
import {
  controlFailure,
  reschedule,
  type RunControlFailure,
  publicAccountPause,
  settingsFailure,
  shownUsageHold,
  storageFailure,
  type FactoryPortDeps,
  type FactoryScope,
} from './factory-port-shared.js';

export type RunControlAction =
  | 'stop'
  | 'retry'
  | 'split'
  | 'approve-merge'
  | 'mark-done'
  | 'hold'
  | 'release'
  | 'close-replaced-pr'
  | 'approve-spec'
  | 'reopen-spec';

/** A controlled run, and the commit the control was for (only an approval names one). */
interface ControlledRun {
  run: FactoryRunView;
  sha: string | null;
}

const withoutSha = (run: FactoryRunView): ControlledRun => ({
  run,
  sha: null,
});

/** How each run control is audited and titled in the member's activities. */
const RUN_CONTROL: Record<
  RunControlAction,
  {
    audit:
      | 'factory.run_stopped'
      | 'factory.run_retried'
      | 'factory.run_split'
      | 'factory.merge_approved'
      | 'factory.run_marked_done'
      | 'factory.run_put_on_hold'
      | 'factory.run_released'
      | 'factory.superseded_pr_closed'
      | 'factory.spec_approved'
      | 'factory.spec_reopened';
    /**
     * The member's activity row, or null when the control records its own
     * (closing a pull request records `factory.close-pr` where it closes it).
     */
    kind:
      | 'factory.stop'
      | 'factory.retry'
      | 'factory.split'
      | 'factory.approve-merge'
      | 'factory.mark-done'
      | 'factory.hold'
      | 'factory.release'
      | 'factory.spec_approved'
      | 'factory.spec_reopened'
      | null;
    /** `label` names the run: `for issue #12`, or its id when it has no issue. */
    auditDetail: (label: string, sha: string | null, reason?: string) => string;
    /** Past tense when it worked; what was asked when it did not (the row shows why). */
    title: (issue: number | null | undefined, sha: string | null, done: boolean) => string;
  }
> = {
  stop: {
    audit: 'factory.run_stopped',
    kind: 'factory.stop',
    auditDetail: (label) => `Factory run ${label} stopped`,
    title: (issue, _sha, done) =>
      `${done ? 'Stopped' : 'Stop'} the factory run${issue ? ` for #${issue}` : ''}`,
  },
  retry: {
    audit: 'factory.run_retried',
    kind: 'factory.retry',
    auditDetail: (label) => `Factory run ${label} retried`,
    title: (issue, _sha, done) =>
      `${done ? 'Retried' : 'Retry'} the factory run${issue ? ` for #${issue}` : ''}`,
  },
  split: {
    audit: 'factory.run_split',
    kind: 'factory.split',
    auditDetail: (label) => `Factory run ${label} split into its parts' issues`,
    // The same words either way: the activity row shows whether it failed.
    title: (issue) => `Split ${issue ? `#${issue}` : 'the factory run'} into its parts`,
  },
  'approve-merge': {
    audit: 'factory.merge_approved',
    kind: 'factory.approve-merge',
    auditDetail: (label, sha) =>
      `Merge of the high-risk change ${label} approved at ${sha ?? 'unknown commit'}`,
    title: (issue, sha, done) =>
      `${done ? 'Approved merging' : 'Approve merging'}${issue ? ` #${issue}` : ''}, a high-risk change${sha ? ` (${sha.slice(0, 7)})` : ''}`,
  },
  'mark-done': {
    audit: 'factory.run_marked_done',
    kind: 'factory.mark-done',
    auditDetail: (label) => `Factory run ${label} marked as done: nothing more was needed`,
    title: (issue, _sha, done) =>
      `${done ? 'Marked' : 'Mark'} the factory run${issue ? ` for #${issue}` : ''} as done`,
  },
  hold: {
    audit: 'factory.run_put_on_hold',
    kind: 'factory.hold',
    auditDetail: (label, _sha, reason) => `Factory run ${label} put on hold: ${reason ?? ''}`,
    title: (issue) => `Put the factory run${issue ? ` for #${issue}` : ''} on hold`,
  },
  release: {
    audit: 'factory.run_released',
    kind: 'factory.release',
    auditDetail: (label) => `Factory run ${label} released from hold`,
    title: (issue, _sha, done) =>
      `${done ? 'Released' : 'Release'} the factory run${issue ? ` for #${issue}` : ''} from hold`,
  },
  'approve-spec': {
    audit: 'factory.spec_approved',
    kind: 'factory.spec_approved',
    auditDetail: (label, revision) =>
      `Spec of factory run ${label} approved at revision ${revision ?? 'unknown'}`,
    title: (issue, _revision, done) =>
      `${done ? 'Approved' : 'Approve'} the spec${issue ? ` of #${issue}` : ''}`,
  },
  'reopen-spec': {
    audit: 'factory.spec_reopened',
    kind: 'factory.spec_reopened',
    auditDetail: (label) => `Spec of factory run ${label} reopened`,
    title: (issue, _sha, done) =>
      `${done ? 'Reopened' : 'Reopen'} the spec${issue ? ` of #${issue}` : ''}`,
  },
  'close-replaced-pr': {
    audit: 'factory.superseded_pr_closed',
    kind: null,
    auditDetail: (label) => `Pull request of replaced factory run ${label} closed`,
    title: (issue, _sha, done) =>
      `${done ? 'Closed' : 'Close'} the pull request of the replaced run${issue ? ` for #${issue}` : ''}`,
  },
};

/** The run control as a row of the member's activities; recording never fails the control. */
function recordRunControl(
  action: RunControlAction,
  userId: string,
  projectId: string,
  issueNumber: number | null | undefined,
  sha: string | null,
  outcome: ServerActivityOutcome,
  /** The thread whose agent asked, when a member did not (factory-agent-tools). */
  askedByThread?: string,
): Promise<void> {
  const { kind, title } = RUN_CONTROL[action];
  if (!kind) return Promise.resolve();
  return recordServerActivity(
    {
      kind,
      userId,
      projectId,
      ...(askedByThread && { threadId: askedByThread }),
      title: `${title(issueNumber, sha, outcome.ok)}${askedByThread ? ' (asked by an agent)' : ''}`,
      input: {
        ...(isNumber(issueNumber) && { issueNumber }),
        ...(action === 'approve-merge' && sha && { sha }),
        ...(action === 'approve-spec' && sha && { revision: Number(sha) }),
      },
      origin: askedByThread ? 'implicit' : 'user',
    },
    outcome,
  );
}

/** What a run control carries besides the run: the approved commit, or the asking thread. */
interface RunControlOptions {
  /** The commit the member was shown (`approve-merge` only). */
  expectedSha?: string;
  /** The thread whose agent asked for a retry or a stop. */
  askedByThread?: string;
  /** Why the run is put on hold (`hold` only). */
  reason?: string;
  /** The spec draft's revision the member was shown (`approve-spec` only). */
  revision?: number;
  /** Remove the earlier attempt's worktrees even with unsaved work (`retry` only). */
  discardUnsaved?: boolean;
}

/**
 * A member's control over one run (stop, retry, split, approve a held merge,
 * mark as done, close a replaced run's pull request): run,
 * audited, and shown in their activities whether it worked or not
 * (track-funny-actions).
 */
export function createRunControl(
  { runs, control, requests }: FactoryPortDeps,
  { ownFactory }: FactoryScope,
) {
  return (
    action: RunControlAction,
    userId: string,
    projectId: string,
    runId: string,
    {
      expectedSha = '',
      askedByThread,
      reason = '',
      revision = -1,
      discardUnsaved = false,
    }: RunControlOptions = {},
  ): ResultAsync<FactoryRunView & FactoryRunOffers, RunControlFailure> =>
    ownFactory(userId, projectId)
      .andThen((factoryId) => {
        const run = {
          stop: () => control.stop(userId, factoryId, runId).map(withoutSha),
          retry: () => control.retry(factoryId, runId, { discardUnsaved }).map(withoutSha),
          split: () => control.split(factoryId, runId).map(withoutSha),
          'approve-merge': () => control.approveMerge(userId, factoryId, runId, expectedSha),
          'mark-done': () => control.markDone(factoryId, runId).map(withoutSha),
          hold: () => control.hold(userId, factoryId, runId, reason).map(withoutSha),
          release: () => control.release(factoryId, runId).map(withoutSha),
          'close-replaced-pr': () =>
            control.closeReplacedPr(factoryId, runId).map(({ run }) => withoutSha(run)),
          // The revision rides in `sha` for the audit and the activity row.
          'approve-spec': () =>
            control
              .approveSpec(userId, factoryId, runId, revision)
              .map((run) => ({ run, sha: String(revision) })),
          'reopen-spec': () => control.reopenSpec(factoryId, runId).map(withoutSha),
        }[action];
        return run().mapErr(controlFailure);
      })
      .andTee(({ run, sha }) => {
        audit({
          action: RUN_CONTROL[action].audit,
          actorId: userId,
          detail: RUN_CONTROL[action].auditDetail(factoryRunLabel(run), sha, reason),
          meta: {
            projectId,
            runId,
            issueNumber: run.issueNumber,
            ...(sha && { sha }),
            ...(reason && { reason }),
            ...(askedByThread && { askedByThread }),
            ...(discardUnsaved && { discardedUnsaved: true }),
          },
        });
        void recordRunControl(
          action,
          userId,
          projectId,
          run.issueNumber,
          sha,
          { ok: true },
          askedByThread,
        );
        // An approval closes the run's pending request; a stop expires it.
        void requests
          .sync(run.id, run, action === 'approve-merge' ? userId : null)
          .mapErr((error) =>
            log.warn('Could not close a factory approval request', {
              namespace: 'factory',
              runId: run.id,
              error: error.message,
            }),
          );
      })
      .orTee((error) => {
        // Nothing was tried yet: the member is asked whether to discard the work.
        if ('unsavedWork' in error && error.unsavedWork && !askedByThread) return;
        // The run's issue, when the run can still be read, names the failed action.
        void runs
          .get(runId)
          .map((run) =>
            recordRunControl(
              action,
              userId,
              projectId,
              run?.issueNumber,
              null,
              { ok: false, error: error.message },
              askedByThread,
            ),
          );
      })
      .map(({ run }) => run)
      .andThen((run) => offered(runs, run));
}

/**
 * The run as a reader gets it: its reason, the controls it offers now and what it waits for,
 * against the runs of its factory. Unreadable siblings mean no newer run is
 * known, so it offers no `close-replaced-pr` this once.
 */
function offered(
  runs: FactoryPortDeps['runs'],
  run: FactoryRunView,
): ResultAsync<FactoryRunView & FactoryRunOffers, never> {
  return runs
    .list(run.factoryId)
    .orElse(() => okAsync([run]))
    .map((all) => withRunOffersAndWaits(run, all));
}

/**
 * Triage without the text of its contract, about a third of a list's bytes. What
 * classes the run stays (`runChangeKind`, `lintCleanupSource`).
 */
function stripTriageText(triage: FactoryRun['triage']): FactoryRun['triage'] {
  if (!triage?.contract) return triage;
  const { lintCleanup, lintRules, changeKind } = triage.contract;
  return {
    ...triage,
    contract: {
      acceptanceCriteria: [],
      likelyPaths: [],
      riskHints: [],
      lintCleanup,
      lintRules,
      changeKind,
    },
  };
}

/**
 * Strip heavy detail fields (review criteria/findings/checklist/summary,
 * proof outputTail/commands/files and the text of triage's contract) from list
 * responses. The board only needs scalar verdicts and `allowsMerge`; full
 * details load on demand via `factory.run`.
 */
function stripListRunDetails<R extends FactoryRun>(run: R): R {
  const regressionProof = run.regressionProof
    ? {
        headSha: run.regressionProof.headSha,
        verdict: run.regressionProof.verdict,
        finding: run.regressionProof.finding,
        kind: run.regressionProof.kind,
        baseSha: run.regressionProof.baseSha,
        ranAt: run.regressionProof.ranAt,
        carriedFrom: run.regressionProof.carriedFrom,
        checkPublished: run.regressionProof.checkPublished,
        allowsMerge: run.regressionProof.allowsMerge,
        agentTried: run.regressionProof.agentTried,
      }
    : null;
  const reviews = run.reviews.map((review) => ({
    sha: review.sha,
    verdict: review.verdict,
    findings: [],
    threadId: review.threadId,
    carriedFrom: review.carriedFrom,
    reviewedAt: review.reviewedAt,
    published: review.published,
    statusPublished: review.statusPublished,
    allowsMerge: reviewAllowsMerge(review),
  }));
  return { ...run, triage: stripTriageText(run.triage), regressionProof, reviews };
}

/** A queue's runs with their offers and waits, and the lanes each run's lane conflicts with. */
const withOffersAndConflicts = (rows: Array<FactoryRunView & { projectId: string }>) =>
  withRunsOffersAndWaits(rows)
    .then((offered) => withLaneConflicts(offered))
    .then((listed) => listed.map(stripListRunDetails));

/** A single run in full, owned by the caller's factory for `projectId`. */
function singleRunOf(
  ownFactoryOr: FactoryScope['ownFactoryOr'],
  runs: FactoryPortDeps['runs'],
  userId: string,
  projectId: string,
  runId: string,
) {
  return ownFactoryOr(userId, projectId, 'Run not found').andThen((factoryId) =>
    runs
      .get(runId)
      .mapErr(storageFailure)
      .andThen((found) =>
        found && found.factoryId === factoryId
          ? ResultAsync.fromSafePromise(withRunOffersAndWaits(found, [found]))
          : errAsync<never, ApiFailure>(failure(404, 'Run not found')),
      ),
  );
}

/** A factory's runs with their offers and waits; none without a factory. */
function listWithOffers(runs: FactoryPortDeps['runs'], factoryId: string | null) {
  return factoryId
    ? runs.list(factoryId).mapErr(storageFailure).map(withRunsOffersAndWaits)
    : okAsync([]);
}

export type ControlledAction = ReturnType<typeof createRunControl>;

/** A member closes the incident that pauses their factory. */
function incidentCloser(
  { incidents, mayWriteRepo }: FactoryPortDeps,
  { configured, unblockedSettings }: FactoryScope,
): FactoryPort['closeIncident'] {
  return async (userId, projectId) => {
    return (
      configured(userId, projectId)
        .andThen((factoryId) =>
          incidents
            .activeForFactory(factoryId)
            .mapErr(storageFailure)
            .andThen((incident) =>
              incident
                ? okAsync({ factoryId, incident })
                : errAsync<never, ApiFailure>(
                    failure(404, 'No incident is open for this factory.'),
                  ),
            ),
        )
        // It pauses every factory on the repository, other users' too: closing it
        // takes what fixing the branch takes, not a project of one's own.
        .andThen((open) =>
          ResultAsync.fromSafePromise(
            mayWriteRepo({ userId, projectId }, open.incident.repo),
          ).andThen((may): ResultAsync<typeof open, ApiFailure> => {
            if (may) return okAsync(open);
            const { repo } = open.incident;
            return errAsync(
              may === null
                ? failure(502, `Your access to ${repo} could not be checked. Try again.`)
                : failure(403, `Closing the incident needs write access to ${repo}.`),
            );
          }),
        )
        .andThen(({ factoryId, incident }) =>
          incidents
            .close(incident.id, userId)
            .mapErr(storageFailure)
            .map(() => {
              audit({
                action: 'factory.incident_closed',
                actorId: userId,
                detail: `Incident on ${incident.baseBranch} of ${incident.repo} closed by a member`,
                meta: { projectId, incidentId: incident.id, repo: incident.repo },
              });
              return factoryId;
            }),
        )
        // The reason the watcher wrote goes with the incident; the next tick writes what holds now.
        .andThen((factoryId) => unblockedSettings(factoryId, userId, projectId))
    );
  };
}

/** The settings, incident, run and approval-request methods of the port. */
export function runPortMethods(
  deps: FactoryPortDeps,
  scope: FactoryScope,
  controlled: ControlledAction,
): Pick<
  FactoryPort,
  | 'settings'
  | 'closeIncident'
  | 'save'
  | 'dropOverride'
  | 'stopRun'
  | 'retryRun'
  | 'splitRun'
  | 'approveMerge'
  | 'markRunDone'
  | 'holdRun'
  | 'releaseRun'
  | 'approveSpec'
  | 'reopenSpec'
  | 'closeReplacedPr'
  | 'setLintCleanup'
  | 'setChangeKind'
  | 'approvalRequests'
  | 'declineApprovalRequest'
  | 'activeRuns'
  | 'queueRuns'
  | 'run'
  | 'runs'
  | 'outcomes'
  | 'outcomeSeries'
> {
  const { settings, runs, control, incidents, requests, accountPauses } = deps;
  const { ownFactory, ownFactoryOr, settingsWithIncident } = scope;
  return {
    async settings(userId, projectId) {
      return settingsWithIncident(userId, projectId);
    },

    closeIncident: incidentCloser(deps, scope),

    async save(userId, projectId, data) {
      const saved = await settings.save(userId, projectId, data).mapErr(settingsFailure);
      if (saved.isErr()) return saved;
      audit({
        action: 'factory.settings_set',
        actorId: userId,
        detail: `Project ${projectId} factory ${saved.value.enabled ? 'enabled' : 'disabled'}`,
        meta: {
          projectId,
          enabled: saved.value.enabled,
          mode: saved.value.mode,
          label: saved.value.label,
        },
      });
      const factoryId = await settings.factoryId(userId, projectId);
      if (factoryId.isOk() && factoryId.value) await reschedule(factoryId.value, projectId);
      // An open incident, account-limit pause or usage hold stays shown after a save: the answer carries it too.
      const incident =
        factoryId.isOk() && factoryId.value
          ? await incidents.activeForFactory(factoryId.value)
          : null;
      const paused = incident?.isOk() && incident.value ? publicIncident(incident.value) : null;
      const accountLimit = publicAccountPause(
        (await accountPauses.activeForUser(userId)).unwrapOr([]),
      );
      return saved.asyncMap(async (view) => {
        const usageHold = await shownUsageHold(userId, view, accountLimit);
        return withStageAgentViews({ ...view, incident: paused, accountLimit, usageHold });
      });
    },

    async dropOverride(userId, projectId, field) {
      return dropOverrideOf(settings, settingsWithIncident, userId, projectId, field);
    },

    async stopRun(userId, projectId, runId) {
      return controlled('stop', userId, projectId, runId);
    },

    async retryRun(userId, projectId, runId, { discardUnsaved }) {
      return controlled('retry', userId, projectId, runId, { discardUnsaved })
        .map((run) => ({ outcome: 'retried' as const, run }))
        .orElse((error) =>
          error.unsavedWork
            ? okAsync({
                outcome: 'unsaved-work' as const,
                worktrees: error.unsavedWork.map(
                  ({ worktreePath, dirtyFileCount, unpushedCommitCount }) => ({
                    worktreePath,
                    dirtyFileCount,
                    unpushedCommitCount,
                  }),
                ),
              })
            : errAsync<never, ApiFailure>(error),
        );
    },

    async splitRun(userId, projectId, runId) {
      return controlled('split', userId, projectId, runId);
    },

    async approveMerge(userId, projectId, runId, expectedSha) {
      return controlled('approve-merge', userId, projectId, runId, { expectedSha });
    },

    async markRunDone(userId, projectId, runId) {
      return controlled('mark-done', userId, projectId, runId);
    },

    async holdRun(userId, projectId, runId, reason) {
      return controlled('hold', userId, projectId, runId, { reason });
    },

    async releaseRun(userId, projectId, runId) {
      return controlled('release', userId, projectId, runId);
    },

    async approveSpec(userId, projectId, runId, revision) {
      return controlled('approve-spec', userId, projectId, runId, { revision });
    },

    async reopenSpec(userId, projectId, runId) {
      return controlled('reopen-spec', userId, projectId, runId);
    },

    async closeReplacedPr(userId, projectId, runId) {
      return ownFactory(userId, projectId)
        .andThen((factoryId) => control.closeReplacedPr(factoryId, runId).mapErr(controlFailure))
        .map(({ run, outcome }) => {
          audit({
            action: 'factory.superseded_pr_closed',
            actorId: userId,
            detail: `Pull request of replaced factory run ${factoryRunLabel(run)}: ${outcome.kind}`,
            meta: { projectId, runId, issueNumber: run.issueNumber, prUrl: run.prUrl },
          });
          return {
            outcome: outcome.kind,
            branchDeleted: outcome.kind === 'merged' ? false : outcome.branchDeleted,
          };
        });
    },

    async setChangeKind(userId, projectId, runId, kind) {
      return ownFactory(userId, projectId)
        .andThen((factoryId) =>
          control.setChangeKind(userId, factoryId, runId, kind).mapErr(controlFailure),
        )
        .andTee((run) =>
          audit({
            action: 'factory.change_kind_set',
            actorId: userId,
            detail: `Factory run ${factoryRunLabel(run)} is a change of kind ${kind}`,
            meta: { projectId, runId, issueNumber: run.issueNumber, kind },
          }),
        )
        .andThen((run) => offered(runs, run));
    },

    async setLintCleanup(userId, projectId, runId, lintCleanup) {
      return ownFactory(userId, projectId)
        .andThen((factoryId) =>
          control.setLintCleanup(userId, factoryId, runId, lintCleanup).mapErr(controlFailure),
        )
        .andTee((run) =>
          audit({
            action: 'factory.lint_cleanup_marked',
            actorId: userId,
            detail: `Factory run ${factoryRunLabel(run)} ${lintCleanup ? 'is a lint cleanup again (veto taken back)' : 'is not a lint cleanup (triage overruled)'}`,
            meta: { projectId, runId, issueNumber: run.issueNumber, lintCleanup },
          }),
        )
        .andThen((run) => offered(runs, run));
    },

    async outcomes(userId, projectId, selection) {
      return outcomesOf(settings, userId, projectId, selection);
    },

    async outcomeSeries(userId, projectId, period, count) {
      return outcomeSeriesOf(settings, userId, projectId, period, count);
    },

    async approvalRequests(userId, projectId) {
      const factoryId = await settings.factoryId(userId, projectId).mapErr(settingsFailure);
      if (factoryId.isErr()) return errAsync(factoryId.error);
      if (!factoryId.value) return okAsync([]);
      const id = factoryId.value;
      return requests
        .listForFactory(id)
        .mapErr(storageFailure)
        .andThen((listed) =>
          // A pending request is brought in line with its run before it is shown.
          ResultAsync.combine(
            listed
              .filter((request) => request.state === 'pending')
              .map((request) =>
                runs
                  .get(request.runId)
                  .mapErr(storageFailure)
                  .andThen((run) => requests.sync(request.runId, run).mapErr(storageFailure)),
              ),
          ).andThen((changed) =>
            changed.some(Boolean)
              ? requests.listForFactory(id).mapErr(storageFailure)
              : okAsync(listed),
          ),
        )
        .map((listed) => listed.map(publicApprovalRequest));
    },

    async declineApprovalRequest(userId, projectId, requestId) {
      return ownFactoryOr(userId, projectId, 'Request not found').andThen((factoryId) =>
        requests
          .get(requestId)
          .mapErr(storageFailure)
          .andThen((request) =>
            request && request.factoryId === factoryId
              ? okAsync(request)
              : errAsync<never, ApiFailure>(failure(404, 'Request not found')),
          )
          .andThen((request) =>
            requests
              .resolve(request.id, 'declined', userId)
              .mapErr(storageFailure)
              .andThen((moved) => {
                if (!moved) {
                  return errAsync<never, ApiFailure>(
                    failure(409, 'This request is no longer pending.'),
                  );
                }
                audit({
                  action: 'factory.approval_declined',
                  actorId: userId,
                  detail: `Declined an agent's request to approve merging the factory run ${request.runId}`,
                  meta: { projectId, runId: request.runId, requestId, sha: request.sha },
                });
                return okAsync(publicApprovalRequest({ ...request, state: 'declined' }));
              }),
          ),
      );
    },

    async activeRuns(userId) {
      return runs
        .activeForOwner(userId)
        .mapErr(storageFailure)
        .map((rows) =>
          withRunsOffersAndWaits(rows).then((listed) => listed.map(stripListRunDetails)),
        );
    },

    async queueRuns(userId) {
      // A run in a lane carries the lanes its lane conflicts with (factory-lanes D7).
      return runs.queueForOwner(userId).mapErr(storageFailure).map(withOffersAndConflicts);
    },

    async run(userId, projectId, runId) {
      return singleRunOf(ownFactoryOr, runs, userId, projectId, runId);
    },

    async runs(userId, projectId) {
      return settings
        .factoryId(userId, projectId)
        .mapErr(settingsFailure)
        .andThen((factoryId) => listWithOffers(runs, factoryId));
    },
  };
}

async function dropOverrideOf(
  settings: FactoryPortDeps['settings'],
  settingsWithIncident: FactoryScope['settingsWithIncident'],
  userId: string,
  projectId: string,
  field: FactoryDefinableField,
) {
  const dropped = await settings.dropOverride(userId, projectId, field).mapErr(settingsFailure);
  if (dropped.isErr()) return dropped;
  audit({
    action: 'factory.settings_set',
    actorId: userId,
    detail: `Project ${projectId} factory dropped member override for "${field}"`,
    meta: { projectId, droppedField: field },
  });
  const factoryId = await settings.factoryId(userId, projectId);
  if (factoryId.isOk() && factoryId.value) await reschedule(factoryId.value, projectId);
  return settingsWithIncident(userId, projectId).map((view) => view ?? dropped.value);
}

async function outcomesOf(
  settings: FactoryPortDeps['settings'],
  userId: string,
  projectId: string,
  selection: FactoryOutcomesSelection,
) {
  const factoryId = await settings.factoryId(userId, projectId).mapErr(settingsFailure);
  if (factoryId.isErr()) return errAsync(factoryId.error);
  // No factory: an empty breakdown, read the same way (it has no runs).
  return readFactoryOutcomes(factoryId.value ?? '', selection).mapErr(storageFailure);
}

async function outcomeSeriesOf(
  settings: FactoryPortDeps['settings'],
  userId: string,
  projectId: string,
  period: FactoryOutcomePeriod,
  count: number,
) {
  const factoryId = await settings.factoryId(userId, projectId).mapErr(settingsFailure);
  if (factoryId.isErr()) return errAsync(factoryId.error);
  // No factory: every period is empty (no run has the empty id).
  return readFactoryOutcomeSeries(factoryId.value ?? '', period, count).mapErr(storageFailure);
}
