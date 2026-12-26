/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * The issue and pull request capabilities of a run's flow attempt (openspec
 * factory-step-capabilities, D7): GitHub read and written as the App with the
 * token capped by the run's enabler.
 */

import { err, ok, type Result } from 'neverthrow';

import { log } from '../../../../lib/logger.js';
import { prNumberOf } from '../../host/index.js';
import type { FactorySplitDeps } from '../../roles/index.js';
import type { FactoryRunScope } from '../../runs/index.js';
import { NO_CHANGE_TRIAGE_LABEL, runReaderOf } from '../factory-action-provider/shared.js';
import type { RunAttempt } from '../factory-flow-runs-provider.js';
import {
  flowOf,
  startBranchOf,
  type FactoryFlowRunsDeps,
  type FactoryRunJob,
} from '../factory-flow-runs-support.js';
import type { RunIssue } from './issue.js';
import { runPullRequestBody, type RunPullRequest } from './pull-request.js';

/** A GitHub write's result, as the steps read it. */
const settled = <E extends { message: string }>(done: Result<unknown, E>): Result<void, string> =>
  done.isOk() ? ok(undefined) : err(done.error.message);

/** The run's issue; it does nothing for a run without one. */
export function runIssueOf(deps: FactoryFlowRunsDeps, attempt: RunAttempt): RunIssue {
  const { job, scope } = attempt;
  const issueNumber = scope.issueNumber;
  const reader = { repo: scope.repo, ownerId: scope.userId, projectId: scope.projectId };
  // Comments and closing read the run's base too (`runReaderOf`), as the steps always did.
  const runReader = runReaderOf(scope);
  const closeIssue = deps.github.closeIssue;
  return {
    labels: job.issue?.labels ?? [],
    currentLabels: async () => {
      if (issueNumber === null) return null;
      const issue = await deps.github.getIssue(reader, issueNumber);
      return issue.isOk() ? (issue.value.labels ?? []) : null;
    },
    text: async () => {
      if (issueNumber === null) return null;
      const text = await deps.github.issueText(reader, issueNumber);
      return text.isOk() ? text.value : null;
    },
    updatedAt: async () => {
      if (issueNumber === null) return null;
      const issue = await deps.github.getIssue(reader, issueNumber);
      return issue.isOk() ? (issue.value.updatedAt ?? null) : null;
    },
    comment: async (body) => {
      if (issueNumber === null) return err('the run has no issue');
      return settled(await deps.github.commentOnIssue(runReader, issueNumber, body));
    },
    close: closeIssue
      ? async (reason) => {
          if (issueNumber === null) return err('the run has no issue');
          return settled(await closeIssue(runReader, issueNumber, reason));
        }
      : null,
    release: async () => {
      if (issueNumber === null) return;
      const relabelled = await deps.github.relabelIssue(reader, issueNumber, {
        remove: job.factory.label || undefined,
        add: NO_CHANGE_TRIAGE_LABEL,
      });
      if (relabelled.isErr()) {
        log.warn('Issue factory could not relabel an issue that ended with no change', {
          namespace: 'factory',
          runId: job.run.id,
          issue: issueNumber,
          error: relabelled.error.message,
        });
      }
    },
    dropLabel: async () => splitDepsFor(deps, job, scope)?.release(true),
    // Without the factory's `split` setting, triage comments the split instead.
    split: job.factory.tooBig === 'split' ? (splitDepsFor(deps, job, scope) ?? null) : null,
  };
}

/**
 * Open, queue and release a split's parts, whatever the factory's `split`
 * setting says: part issues are opened as the App with the token capped by
 * the enabler, like every other write of the run, and queued with the run's
 * own flow.
 */
export function splitDepsFor(
  deps: FactoryFlowRunsDeps,
  job: FactoryRunJob,
  scope: FactoryRunScope,
): FactorySplitDeps | undefined {
  const open = deps.github.createIssue;
  const parent = scope.issueNumber;
  if (!open || parent === null) return undefined;
  const reader = { repo: scope.repo, ownerId: scope.userId, projectId: scope.projectId };
  return {
    openIssue: async (issue) => {
      const created = await open(reader, issue);
      return created.isOk() ? ok(created.value.number) : err(created.error.message);
    },
    queue: async (parts) => {
      if (parts.length === 0) return;
      const issueNumbers = parts.map((part) => part.number);
      const queued = await deps.runs.enqueue({
        factoryId: job.factory.id,
        issueNumbers,
        // The part's title, so its card names it before triage reads the issue.
        issueTitles: new Map(parts.map((part) => [part.number, part.title])),
        flowName: flowOf(job),
      });
      if (queued.isErr()) {
        log.warn('Issue factory could not queue the parts of a split issue', {
          namespace: 'factory',
          runId: job.run.id,
          issues: issueNumbers,
          error: queued.error.message,
        });
      }
    },
    release: async (complete) => {
      const relabelled = await deps.github.relabelIssue(reader, parent, {
        remove: job.factory.label || undefined,
        add: complete ? undefined : NO_CHANGE_TRIAGE_LABEL,
      });
      if (relabelled.isErr()) {
        log.warn('Issue factory could not take its label off a split issue', {
          namespace: 'factory',
          runId: job.run.id,
          issue: parent,
          error: relabelled.error.message,
        });
      }
    },
  };
}

/** The run's pull request: the one an earlier attempt found, then the one this attempt finds. */
export function runPullRequestOf(deps: FactoryFlowRunsDeps, attempt: RunAttempt): RunPullRequest {
  const { job, scope } = attempt;
  const reader = runReaderOf(scope);
  let prUrl = job.run.prUrl;
  const ref = () => {
    const number = prNumberOf(prUrl);
    if (number === null) return null;
    return {
      repo: scope.repo,
      number,
      branch: scope.branch,
      userId: scope.userId,
      projectId: scope.projectId,
    };
  };
  const startBranch = startBranchOf(job.run);
  return {
    ref,
    url: () => prUrl,
    found: (url) => {
      prUrl = url;
    },
    comment: async (body) => {
      const pr = ref();
      if (!pr) return err('the run has no pull request');
      return settled(await deps.github.commentOnIssue(reader, pr.number, body));
    },
    port: deps.github.pullRequests,
    find: () => deps.github.findPullRequest(reader, scope.branch),
    branchAhead: () => deps.github.branchAhead(reader, scope.branch, startBranch ?? undefined),
    // A stacked run, once its blocker landed (D10): read where the pull request is now.
    retarget: async (base) => {
      const live = (await deps.runs.get(job.run.id)).unwrapOr(null);
      const pr = prNumberOf(live?.prUrl ?? null);
      const retarget = deps.github.pullRequests.retarget;
      if (pr === null || !retarget) return err('the run has no pull request to retarget');
      const done = await retarget(
        { repo: scope.repo, number: pr, userId: scope.userId, projectId: scope.projectId },
        base,
      );
      return done.mapErr((e) => e.message);
    },
    body: runPullRequestBody(deps.github.pullRequests, ref),
    defaultBranch: async () => await deps.github.defaultBranch(reader),
    missingBase: missingBaseOf(deps, attempt),
    startBranch,
  };
}

/**
 * The run's base as stored now, when GitHub says it is gone (issue #604): the
 * row is read again, so a base replaced since the attempt started counts.
 */
function missingBaseOf(
  deps: FactoryFlowRunsDeps,
  attempt: RunAttempt,
): RunPullRequest['missingBase'] {
  const { job, scope } = attempt;
  const branchExists = deps.github.branchExists;
  if (!branchExists) return null;
  return async () => {
    const live = (await deps.runs.get(job.run.id)).unwrapOr(null);
    const reader = runReaderOf({ ...scope, baseBranch: live?.baseBranch ?? scope.baseBranch });
    const base = await deps.github.defaultBranch(reader);
    if (base.isErr()) return null;
    const exists = await branchExists(reader, base.value);
    return exists.isOk() && !exists.value ? base.value : null;
  };
}
