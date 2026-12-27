/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * The `integrate` step of a factory flow (openspec factory-integration D5,
 * D7): the runner merges the base branch into the run's branch in the run's
 * own checkout, with the merge driver, rerere and the declared regenerators,
 * runs the declared checks and pushes. The server only asks and reads the
 * outcome:
 *
 * - `up-to-date` / `merged`: ok, the flow goes on to CI with the new head.
 * - `conflict`: ok with `outcome: conflict` and feedback (the conflicted paths
 *   and what the base changed there), so the merge loop sends it to `address`.
 * - `failed`: the step fails.
 *
 * Review freshness: a merge that settled nothing (no path changed on both
 * sides, nothing regenerated) keeps the review of the commit before it; a merge
 * that settled something changed code nobody reviewed, so the review gate runs
 * again, limited to the settled paths (`integrationOf`).
 */

import type { FactoryRunMetrics } from '@funny/shared/contracts/factory';
import type { IntegrateConfig } from '@funny/workflows';
import type { ActionResult } from '@funny/workflows/compiler';
import type { Result } from 'neverthrow';

import type { IntegrationScope } from '../roles/index.js';
import {
  runStepOnRunner,
  type FactoryStepDeps,
  type IntegrateStepResult,
} from '../runner-jobs/index.js';

export interface FactoryIntegrateDeps {
  steps?: FactoryStepDeps;
  /** The run's checkout: the implementing thread. */
  threadId(): string | undefined;
  branch: string;
  /** The repository's default branch, merged in. */
  defaultBranch?: () => PromiseLike<Result<string, { message: string }>>;
  /**
   * Asked when integrating `branch` failed: whether it was the branch of a
   * blocker that merged meanwhile (GitHub deletes it), so `defaultBranch` now
   * names another one to integrate instead.
   */
  baseLanded?: (branch: string) => Promise<boolean>;
  config: IntegrateConfig;
  signal: AbortSignal;
  metrics(): FactoryRunMetrics;
  count(next: FactoryRunMetrics, attributes: Record<string, string>): Promise<void>;
  /** A round that had to merge the base, as the integrate gate's decision (openspec factory-gate-outcomes). */
  decided(decision: {
    headSha: string | null;
    outcome: 'pass' | 'sent_back' | 'hold';
    reason: string;
  }): Promise<void>;
  /** The merge only brought the base in: the review and proof of `from` hold for `to`. */
  carry(from: string, to: string): Promise<void>;
  /**
   * What the code host says of the merge the runner reports, which is a claim:
   * the job runs in the checkout the implementing agent writes. `clean`: `to`
   * is exactly `from` with the base merged in. `base-merge`: it merges the base
   * into `from`, and may hold more. `other`: it is no such merge, or it could
   * not be read.
   */
  mergeOnHost(from: string, to: string): Promise<'clean' | 'base-merge' | 'other'>;
  /**
   * A conflict is about to go to the implementing agent: counts the round, or
   * returns the result that parks the run when its merge rounds are spent.
   */
  toImplementer(): Promise<ActionResult | null>;
}

/** The whole integrate step may run for at most an hour (the runner refuses more). */
const INTEGRATE_TIMEOUT_MS = 3_600_000;

/** What the implementing agent is told when the base does not merge in by itself. */
function conflictFeedback(result: IntegrateStepResult, base: string): string {
  const diff = result.baseDiff.trim();
  return [
    `Merging the base branch ${base} into this branch left conflicts that could not be settled without you, in:`,
    ...result.conflictedPaths.map((path) => `- ${path}`),
    '',
    `Merge origin/${base} into the branch (a merge, never a rebase), resolve them keeping both changes' intent, run the tests, commit and push.`,
    ...(diff
      ? [
          '',
          `What ${base} changed in those paths since this branch left it:`,
          '```diff',
          diff,
          '```',
        ]
      : []),
  ].join('\n');
}

/** A round that merged the base: settled without the agent, sent to it, or left for a person. */
function integrateGateDecision(
  result: IntegrateStepResult,
  parked: boolean,
  settled: boolean,
): Parameters<FactoryIntegrateDeps['decided']>[0] {
  const headSha = result.headAfter ?? result.headBefore ?? null;
  if (result.outcome === 'conflict') {
    return { headSha, outcome: parked ? 'hold' : 'sent_back', reason: 'conflict' };
  }
  return { headSha, outcome: 'pass', reason: settled ? 'settled' : 'merged' };
}

export function createFactoryIntegrate(deps: FactoryIntegrateDeps) {
  /** Merge commits this run made, by sha, with what they settled. */
  const integrations = new Map<string, IntegrationScope>();

  /** Count the round; `parked`: its conflict did not go to the agent, the run waits for a person. */
  async function counted(result: IntegrateStepResult, parked: boolean): Promise<void> {
    if (result.outcome === 'up-to-date' || result.outcome === 'failed') return;
    const metrics = deps.metrics();
    const settled =
      result.outcome === 'merged' &&
      result.resolvedPaths.length + result.regeneratedPaths.length > 0;
    await deps.count(
      {
        ...metrics,
        integrateRounds: metrics.integrateRounds + 1,
        conflictsResolvedWithoutLlm: metrics.conflictsResolvedWithoutLlm + (settled ? 1 : 0),
        conflictsSentToAgent:
          metrics.conflictsSentToAgent + (result.outcome === 'conflict' && !parked ? 1 : 0),
        weaveIntegrations: metrics.weaveIntegrations + (result.weave ? 1 : 0),
      },
      { event: `integrate_${result.outcome}` },
    );
    await deps.decided(integrateGateDecision(result, parked, settled));
  }

  /**
   * What the merge leaves of the review before it: all of it, only what the
   * merge settled to look at, or nothing (the whole change is reviewed again).
   */
  async function noteMerge(result: IntegrateStepResult): Promise<void> {
    const paths = [...new Set([...result.resolvedPaths, ...result.regeneratedPaths])];
    const found = await deps.mergeOnHost(result.headBefore, result.headAfter);
    if (paths.length === 0 && found === 'clean') {
      await deps.carry(result.headBefore, result.headAfter);
    } else if (paths.length > 0 && found !== 'other') {
      integrations.set(result.headAfter, { from: result.headBefore, paths });
    }
  }

  /** The step's result for the flow, after review freshness is applied. */
  async function resultOf(result: IntegrateStepResult, base: string): Promise<ActionResult> {
    const metadata = {
      outcome: result.outcome,
      headBefore: result.headBefore,
      headAfter: result.headAfter,
      resolvedPaths: result.resolvedPaths,
      regeneratedPaths: result.regeneratedPaths,
      conflictedPaths: result.conflictedPaths,
      weave: result.weave,
      // For templates: a section that shows only when the implementer must resolve it.
      conflict: result.outcome === 'conflict',
    };
    if (result.outcome === 'failed') return { ok: false, error: result.message, metadata };
    if (result.outcome === 'conflict') {
      const parked = await deps.toImplementer();
      await counted(result, parked !== null);
      if (parked) return parked;
      const feedback = conflictFeedback(result, base);
      return { ok: true, output: 'conflict', metadata: { ...metadata, feedback } };
    }
    if (result.outcome === 'merged') {
      await noteMerge(result);
    }
    return { ok: true, output: result.outcome, metadata };
  }

  /** Merge `base` into the run's branch on the runner: its result, or why the step fails. */
  async function mergeOnRunner(
    steps: FactoryStepDeps,
    threadId: string,
    base: string,
  ): Promise<{ result: IntegrateStepResult } | { error: string }> {
    const run = await runStepOnRunner(
      steps,
      threadId,
      {
        kind: 'integrate',
        baseBranch: base,
        branch: deps.branch,
        regenerators: deps.config.regenerators,
        checks: deps.config.checks,
        timeoutMs: INTEGRATE_TIMEOUT_MS,
      },
      deps.signal,
    );
    if (run.kind === 'unavailable') return { error: `integrate could not run: ${run.why}` };
    if (run.result.kind !== 'integrate') return { error: 'integrate: unexpected result.' };
    return { result: run.result };
  }

  return {
    /** What the integration merge `sha` settled, when this run made it and it settled something. */
    integrationOf: (sha: string): IntegrationScope | null => integrations.get(sha) ?? null,

    async integrate(): Promise<ActionResult> {
      if (!deps.steps) {
        return {
          ok: false,
          error: 'integrate is not available: this server cannot run factory steps on a runner.',
        };
      }
      const threadId = deps.threadId();
      if (!threadId) {
        return {
          ok: false,
          error: 'integrate needs the run checkout: an agent step has to start it first.',
        };
      }
      if (!deps.defaultBranch)
        return { ok: false, error: 'integrate: the base branch is unknown.' };
      const base = await deps.defaultBranch();
      if (base.isErr()) return { ok: false, error: `integrate: ${base.error.message}` };
      let branch = base.value;
      let merged = await mergeOnRunner(deps.steps, threadId, branch);
      // Once: the branch it names next is the default one, which nobody deletes.
      if (
        'result' in merged &&
        merged.result.outcome === 'failed' &&
        (await deps.baseLanded?.(branch))
      ) {
        const next = await deps.defaultBranch();
        if (next.isErr()) return { ok: false, error: `integrate: ${next.error.message}` };
        branch = next.value;
        merged = await mergeOnRunner(deps.steps, threadId, branch);
      }
      if ('error' in merged) return { ok: false, error: merged.error };
      const { result } = merged;
      if (result.outcome !== 'conflict') await counted(result, false);
      return resultOf(result, branch);
    },
  };
}
