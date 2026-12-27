/**
 * The `integrate` step on the server (openspec factory-integration 3.2-3.4b):
 * it asks the run's runner, reads the outcome, keeps the review of a merge that
 * settled nothing, and scopes the next review to what a merge settled.
 */
import { describe, expect, test } from 'bun:test';

import { EMPTY_FACTORY_RUN_METRICS, type FactoryRunMetrics } from '@funny/shared/contracts/factory';
import { EMPTY_INTEGRATE_CONFIG, type IntegrateConfig } from '@funny/workflows';
import { ok, okAsync } from 'neverthrow';

import {
  MAX_MERGE_ROUNDS_TO_AGENT,
  MERGE_HOLD_REASONS,
} from '../../../services/factory/engine/factory-action-provider.js';
import { createFactoryIntegrate } from '../../../services/factory/engine/factory-integrate.js';
import { testProvider } from '../../../services/factory/engine/factory-step-capabilities/testing.js';
import {
  loadFactoryFlow,
  type FactoryFlowError,
} from '../../../services/factory/flow/factory-flow.js';
import type { FactoryStepDeps } from '../../../services/factory/runner-jobs/factory-step-runner.js';
import type { UpdateRunInput } from '../../../services/factory/runs/factory-runs.js';

const integrateResult = (over: Record<string, unknown> = {}) => ({
  kind: 'integrate',
  outcome: 'merged',
  headBefore: 'a'.repeat(40),
  headAfter: 'b'.repeat(40),
  resolvedPaths: [],
  regeneratedPaths: [],
  conflictedPaths: [],
  baseDiff: '',
  weave: false,
  message: 'ok',
  ...over,
});

function setup(
  result: Record<string, unknown>,
  config: IntegrateConfig = EMPTY_INTEGRATE_CONFIG,
  onHost: 'clean' | 'base-merge' | 'other' = 'clean',
) {
  const started: Array<Record<string, unknown>> = [];
  const carried: Array<[string, string]> = [];
  const decisions: unknown[] = [];
  let metrics: FactoryRunMetrics = { ...EMPTY_FACTORY_RUN_METRICS };
  const steps: FactoryStepDeps = {
    startStep: async (_threadId, body) => {
      started.push(body);
      return ok({ stepId: 's1', state: 'running' });
    },
    pollStep: async () => ok({ state: 'done', result }),
    pollMs: 1,
  };
  const integration = createFactoryIntegrate({
    steps,
    threadId: () => 'impl',
    branch: 'factory/issue-7-r1',
    defaultBranch: () => Promise.resolve(ok('main')),
    config,
    signal: new AbortController().signal,
    metrics: () => metrics,
    count: async (next) => {
      metrics = next;
    },
    carry: async (from, to) => {
      carried.push([from, to]);
    },
    mergeOnHost: async () => onHost,
    toImplementer: async () => null,
    decided: async (decision) => {
      decisions.push(decision);
    },
  });
  return { integration, started, carried, decisions, metrics: () => metrics };
}

describe('integrate', () => {
  test('asks the runner to merge the default branch into the run branch with the config', async () => {
    const config = {
      regenerators: [{ paths: ['bun.lock'], run: 'bun install', timeoutMs: 600_000 }],
      checks: ['bun run typecheck'],
    };
    const { integration, started } = setup(integrateResult({ outcome: 'up-to-date' }), config);
    const result = await integration.integrate();
    expect(result).toMatchObject({ ok: true, metadata: { outcome: 'up-to-date' } });
    expect(started[0]).toMatchObject({
      kind: 'integrate',
      baseBranch: 'main',
      branch: 'factory/issue-7-r1',
      regenerators: config.regenerators,
      checks: config.checks,
    });
  });

  // #820 and #823 (2026-12-27): the blocker merged, and GitHub deleted its branch, mid-step.
  test("a blocker's branch that is gone is integrated as the default branch, once", async () => {
    const gone = integrateResult({ outcome: 'failed', message: "couldn't find remote ref" });
    const run = async (landed: boolean, results: Array<Record<string, unknown>>) => {
      const bases: unknown[] = [];
      const names = ['factory/issue-6-r0', 'main'];
      const integration = createFactoryIntegrate({
        steps: {
          startStep: async (_threadId, body) => {
            bases.push('baseBranch' in body && body.baseBranch);
            return ok({ stepId: 's1', state: 'running' });
          },
          pollStep: async () => ok({ state: 'done', result: results.shift() ?? gone }),
          pollMs: 1,
        },
        threadId: () => 'impl',
        branch: 'factory/issue-7-r1',
        defaultBranch: async () => ok(names.shift() ?? 'main'),
        baseLanded: async (branch) => landed && branch !== 'main',
        config: EMPTY_INTEGRATE_CONFIG,
        signal: new AbortController().signal,
        metrics: () => EMPTY_FACTORY_RUN_METRICS,
        count: async () => {},
        carry: async () => {},
        mergeOnHost: async () => 'clean',
        toImplementer: async () => null,
        decided: async () => {},
      });
      return { result: await integration.integrate(), bases };
    };
    expect(await run(true, [gone, integrateResult()])).toMatchObject({
      result: { ok: true, output: 'merged' },
      bases: ['factory/issue-6-r0', 'main'],
    });
    expect(await run(true, [gone, gone])).toMatchObject({
      result: { ok: false },
      bases: ['factory/issue-6-r0', 'main'],
    });
    // The blocker is still at work: what failed is the step's own.
    expect(await run(false, [gone])).toMatchObject({
      result: { ok: false },
      bases: ['factory/issue-6-r0'],
    });
  });

  test('a merge that settled nothing keeps the review of the commit before it', async () => {
    const { integration, carried, metrics } = setup(integrateResult());
    expect((await integration.integrate()).ok).toBe(true);
    expect(carried).toEqual([['a'.repeat(40), 'b'.repeat(40)]]);
    expect(integration.integrationOf('b'.repeat(40))).toBeNull();
    expect(metrics()).toMatchObject({
      integrateRounds: 1,
      conflictsResolvedWithoutLlm: 0,
      weaveIntegrations: 0,
    });
  });

  // The runner's word: a hook of the checkout may have added a commit, or files.
  test('a merge the host does not confirm keeps no review', async () => {
    for (const onHost of ['base-merge', 'other'] as const) {
      const { integration, carried } = setup(integrateResult(), EMPTY_INTEGRATE_CONFIG, onHost);
      expect((await integration.integrate()).ok).toBe(true);
      expect(carried).toEqual([]);
      expect(integration.integrationOf('b'.repeat(40))).toBeNull();
    }
    // Paths settled on a commit that is no merge of the base: the whole change is reviewed.
    const settled = integrateResult({ resolvedPaths: ['src/a.ts'] });
    const { integration } = setup(settled, EMPTY_INTEGRATE_CONFIG, 'other');
    await integration.integrate();
    expect(integration.integrationOf('b'.repeat(40))).toBeNull();
  });

  test('a round merged with weave as the driver is counted (the readiness check reads it)', async () => {
    const { integration, metrics } = setup(integrateResult({ weave: true }));
    expect((await integration.integrate()).ok).toBe(true);
    expect(metrics()).toMatchObject({ integrateRounds: 1, weaveIntegrations: 1 });
  });

  test('a merge that settled conflicts is reviewed again, only where it settled them', async () => {
    const { integration, carried, metrics } = setup(
      integrateResult({ resolvedPaths: ['src/a.ts'], regeneratedPaths: ['bun.lock'] }),
    );
    expect((await integration.integrate()).ok).toBe(true);
    expect(carried).toEqual([]);
    expect(integration.integrationOf('b'.repeat(40))).toEqual({
      from: 'a'.repeat(40),
      paths: ['src/a.ts', 'bun.lock'],
    });
    expect(metrics()).toMatchObject({ integrateRounds: 1, conflictsResolvedWithoutLlm: 1 });
  });

  test('a real conflict passes with feedback for the implementer, so the loop can send it', async () => {
    const { integration, carried, decisions, metrics } = setup(
      integrateResult({
        outcome: 'conflict',
        headAfter: 'a'.repeat(40),
        conflictedPaths: ['src/a.ts'],
        baseDiff: '+base line',
      }),
    );
    const result = await integration.integrate();
    expect(result).toMatchObject({
      ok: true,
      output: 'conflict',
      metadata: { outcome: 'conflict' },
    });
    const feedback = String(result.metadata?.feedback);
    expect(feedback).toContain('- src/a.ts');
    expect(feedback).toContain('+base line');
    expect(feedback).toContain('never a rebase');
    expect(carried).toEqual([]);
    expect(metrics()).toMatchObject({ integrateRounds: 1, conflictsSentToAgent: 1 });
    // Openspec factory-gate-outcomes: the round is the integrate gate sending it back.
    expect(decisions).toEqual([
      { headSha: 'a'.repeat(40), outcome: 'sent_back', reason: 'conflict' },
    ]);
  });

  test('a failed integration fails the step', async () => {
    const { integration } = setup(integrateResult({ outcome: 'failed', message: 'check failed' }));
    expect(await integration.integrate()).toMatchObject({ ok: false, error: 'check failed' });
  });
});

describe('.funny/integrate.yaml with the flow', () => {
  const flowYaml = `name: custom
nodes:
  - id: implement
    spawn_agent: { prompt: go }
  - id: integrate
    depends_on: [implement]
    integrate: {}
`;
  const reads = (integrateYaml: string | null) => ({
    readDefaultBranchFile: async (path: string) => {
      if (path === '.funny/workflows/custom.yaml') return ok(flowYaml);
      if (path === '.funny/integrate.yaml') return ok(integrateYaml);
      return ok(null);
    },
  });
  const invalid = (error: FactoryFlowError) => {
    if (error.kind !== 'invalid') throw new Error(`expected invalid, got ${error.kind}`);
    return error;
  };

  test('a valid file is loaded with the flow', async () => {
    const loaded = await loadFactoryFlow(
      'custom',
      reads('regenerate:\n  - paths: [bun.lock]\n    run: bun install\n'),
    );
    expect(loaded._unsafeUnwrap().integrate.regenerators).toEqual([
      { paths: ['bun.lock'], run: 'bun install', timeoutMs: 600_000 },
    ]);
  });

  test('no file: nothing is regenerated', async () => {
    const loaded = await loadFactoryFlow('custom', reads(null));
    expect(loaded._unsafeUnwrap().integrate).toEqual({ regenerators: [], checks: [] });
  });

  test('an invalid file fails the load, naming the file and field', async () => {
    const loaded = await loadFactoryFlow(
      'custom',
      reads('regenerate:\n  - paths: ["pkgs/[ab]/x.lock"]\n    run: bun install\n'),
    );
    expect(invalid(loaded._unsafeUnwrapErr()).problems).toEqual([
      {
        step: '.funny/integrate.yaml',
        field: 'regenerate[0].paths[0]',
        message: expect.any(String),
      },
    ]);
  });
});

describe('the merge rounds that reach the implementer (3.4c)', () => {
  /** A provider whose runner reports a real conflict at every integration. */
  function conflicting(flowIntegrates = true) {
    const recorded: UpdateRunInput[] = [];
    const steps: FactoryStepDeps = {
      startStep: async () => ok({ stepId: 's1', state: 'running' }),
      pollStep: async () =>
        ok({
          state: 'done',
          result: integrateResult({ outcome: 'conflict', conflictedPaths: ['src/a.ts'] }),
        }),
      pollMs: 1,
    };
    const provider = testProvider({
      scope: {
        runId: 'r1',
        userId: 'alice',
        projectId: 'p1',
        repo: 'o/r',
        mode: 'local',
        issueNumber: 7,
        issueTitle: 'Fix it',
        branch: 'factory/issue-7-r1',
      },
      threadIds: ['impl'],
      prUrl: null,
      launchStartedAt: null,
      findLaunched: async () => null,
      launch: async () => ok({ thread: { id: 't' }, threadId: 't', runnerId: 'r' }),
      waitThread: async () => ({ status: 'completed' as const, output: 'done' }),
      steps,
      flowIntegrates,
      defaultBranch: () => Promise.resolve(ok('main')),
      github: {
        branchAhead: () => okAsync(true),
        commentOnIssue: () => okAsync(undefined),
        findPullRequest: () => okAsync(null),
        pullRequests: {} as never,
      },
      record: async (input) => {
        recorded.push(input);
      },
      signal: new AbortController().signal,
    });
    return { provider, recorded };
  }

  test('two conflicts reach the implementer; the third parks the run for a person', async () => {
    const { provider, recorded } = conflicting();
    expect(await provider.integrate!({})).toMatchObject({ ok: true, output: 'conflict' });
    expect(await provider.integrate!({})).toMatchObject({ ok: true, output: 'conflict' });
    const third = await provider.integrate!({});
    expect(third).toMatchObject({
      ok: false,
      metadata: { outcome: 'held', reason: MERGE_HOLD_REASONS.mergeRounds },
    });
    expect(recorded).toContainEqual(
      expect.objectContaining({ state: 'waiting_human', failureReason: 'merge rounds spent' }),
    );
    expect(
      recorded.flatMap((input) => (input.metrics ? [input.metrics] : [])).at(-1),
    ).toMatchObject({
      mergeRoundsToAgent: MAX_MERGE_ROUNDS_TO_AGENT,
      conflictsSentToAgent: 2,
      integrateRounds: 3,
    });
  });
});
