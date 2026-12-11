/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * Executes one benchmark trial (openspec factory-definition-and-measurement,
 * task 7.5):
 * - Claims the trial via CAS (`queued -> running`).
 * - Prepares a checkout limited to `baseSha` and its ancestors.
 * - Runs the implementing step with the configuration's `stage_agents`, pushes
 *   a throwaway branch, and runs the regression proof.
 * - NEVER opens a pull request, waits for CI, requests a review, or merges.
 * - ALWAYS deletes the pushed trial branch on every ending (proved, failed,
 *   exception, or cancelled).
 */

import type { FactoryBenchmarksRepository } from './benchmark-store.js';

export interface BenchmarkTrialExecInput {
  trialId: string;
  taskId: string;
  issueNumber: number;
  baseSha: string;
  branchName: string;
  issuePrompt: string;
  triageContract?: string | null;
  networkPolicyEnforced: boolean;
  signal: AbortSignal;
}

export interface BenchmarkTrialExecDeps {
  repo: FactoryBenchmarksRepository;
  /** Clone/checkout pinned strictly to `baseSha` and its ancestors on `branchName`. */
  prepareCheckout: (baseSha: string, branchName: string) => Promise<void>;
  /** Run the implementing agent and push `branchName`; returns head SHA and fix count. */
  runImplement: (input: {
    branchName: string;
    prompt: string;
    triageContract?: string | null;
    signal: AbortSignal;
  }) => Promise<
    | { ok: true; headSha: string; agentFixes: number }
    | { ok: false; error: string; agentFixes: number }
  >;
  /** Run regression proof against `(baseSha, headSha)`. */
  runProof: (baseSha: string, headSha: string) => Promise<{ ok: boolean; error?: string }>;
  /** Optional post-trial scorers (ignoring sampling). */
  runScorers?: (headSha: string) => Promise<Record<string, string>>;
  /** Delete the remote/local trial branch; called unconditionally on every ending. */
  deleteBranch: (branchName: string) => Promise<void>;
  now?: () => number;
}

export type BenchmarkTrialExecOutcome =
  | { state: 'skipped' }
  | { state: 'cancelled' }
  | { state: 'proved'; durationMs: number; agentFixes: number }
  | { state: 'failed'; durationMs: number; agentFixes: number; error: string };

export async function executeBenchmarkTrial(
  input: BenchmarkTrialExecInput,
  deps: BenchmarkTrialExecDeps,
): Promise<BenchmarkTrialExecOutcome> {
  const now = deps.now ?? Date.now;
  const startedMs = now();
  const claimed = await deps.repo.startTrial(
    input.trialId,
    input.branchName,
    new Date(startedMs).toISOString(),
  );
  if (!claimed) return { state: 'skipped' };

  let branchPushed = false;
  try {
    if (input.signal.aborted) return { state: 'cancelled' };

    await deps.prepareCheckout(input.baseSha, input.branchName);
    if (input.signal.aborted) return { state: 'cancelled' };

    const impl = await deps.runImplement({
      branchName: input.branchName,
      prompt: input.issuePrompt,
      triageContract: input.triageContract,
      signal: input.signal,
    });
    branchPushed = true;

    if (input.signal.aborted) return { state: 'cancelled' };

    if (!impl.ok) {
      const durationMs = Math.max(0, now() - startedMs);
      await deps.repo.finishTrial(
        input.trialId,
        {
          state: 'failed',
          durationMs,
          agentFixes: impl.agentFixes,
          networkPolicyEnforced: input.networkPolicyEnforced,
          error: impl.error,
        },
        new Date(now()).toISOString(),
      );
      return { state: 'failed', durationMs, agentFixes: impl.agentFixes, error: impl.error };
    }

    const proof = await deps.runProof(input.baseSha, impl.headSha);
    const scorerLabels = deps.runScorers ? await deps.runScorers(impl.headSha) : undefined;
    const durationMs = Math.max(0, now() - startedMs);
    const finalState = proof.ok ? 'proved' : 'failed';

    await deps.repo.finishTrial(
      input.trialId,
      {
        state: finalState,
        durationMs,
        agentFixes: impl.agentFixes,
        networkPolicyEnforced: input.networkPolicyEnforced,
        scorerLabels,
        error: proof.ok ? null : (proof.error ?? 'Regression proof failed'),
      },
      new Date(now()).toISOString(),
    );

    return proof.ok
      ? { state: 'proved', durationMs, agentFixes: impl.agentFixes }
      : {
          state: 'failed',
          durationMs,
          agentFixes: impl.agentFixes,
          error: proof.error ?? 'Regression proof failed',
        };
  } finally {
    if (branchPushed || input.signal.aborted) {
      await deps.deleteBranch(input.branchName);
    }
  }
}
