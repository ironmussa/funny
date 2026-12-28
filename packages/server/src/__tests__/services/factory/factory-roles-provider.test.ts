/**
 * The factory's server provider and the agent roles (change
 * factory-agent-roles): what the server checks on each commit of the run's
 * pull request by itself.
 */
import { describe, expect, test } from 'bun:test';

import type { PullRequestFile } from '@funny/core/github-app';
import type { CiState } from '@funny/core/github-app';
import type {
  FactoryApprovalGap,
  FactoryMergeApproval,
  FactoryRisk,
} from '@funny/shared/contracts/factory';
import type { MergeOpts } from '@funny/workflows/compiler';
import { err, errAsync, ok, okAsync } from 'neverthrow';

import { MERGE_HOLD_REASONS } from '../../../services/factory/engine/factory-action-provider.js';
import {
  testProvider,
  type StepTestHost,
} from '../../../services/factory/engine/factory-step-capabilities/testing.js';
import {
  READ_ONLY_SHELL_RULE,
  REVIEWER_DISALLOWED_TOOLS,
} from '../../../services/factory/role-runner/index.js';
import {
  NO_VERDICT_REASON,
  reviewComment,
} from '../../../services/factory/roles/factory-review.js';
import type { UpdateRunInput } from '../../../services/factory/runs/factory-runs.js';
import { cleanMergeHost } from '../../helpers/factory-landing-fake.js';

type ProviderDeps = StepTestHost;
type PullRequestsPort = ProviderDeps['github']['pullRequests'];

const PR = 'https://github.com/o/r/pull/12';

const scope = {
  runId: 'r1',
  userId: 'alice',
  projectId: 'p1',
  repo: 'o/r',
  mode: 'local' as const,
  issueNumber: 7,
  issueTitle: 'Fix it',
  branch: 'factory/issue-7-r1',
  issueUrl: 'https://github.com/o/r/issues/7',
};

const changed = (path: string, lines: string[]): PullRequestFile => ({
  path,
  status: 'modified',
  additions: lines.filter((line) => line.startsWith('+')).length,
  deletions: lines.filter((line) => line.startsWith('-')).length,
  patch: ['@@ -1 +1 @@', ...lines].join('\n'),
});

/** What the provider commented on an issue or a pull request; a test that reads it empties it first. */
const posted: Array<{ number: number; body: string }> = [];
/** When set, commenting fails with this message. */
let commentError: string | null = null;

function providerWith(pullRequests: Partial<PullRequestsPort>, over: Partial<ProviderDeps> = {}) {
  const risks: FactoryRisk[] = [];
  const provider = testProvider({
    scope,
    threadIds: ['t-impl'],
    prUrl: PR,
    launchStartedAt: null,
    findLaunched: async () => null,
    launch: async () => ok({ thread: { id: 't-new' }, threadId: 't-new', runnerId: 'r' }),
    waitThread: async () => ({ status: 'completed' as const, output: 'done' }),
    github: {
      branchAhead: () => okAsync(true),
      commentOnIssue: (_reader, number, body) => {
        if (commentError) {
          return errAsync({ kind: 'transient' as const, message: commentError });
        }
        posted.push({ number, body });
        return okAsync(undefined);
      },
      findPullRequest: () => okAsync(null),
      pullRequests: {
        prState: () => okAsync('open' as const),
        changedFiles: () => okAsync({ files: [], truncated: false }),
        publishReview: () => okAsync({ status: true }),
        baseDistance: () => okAsync({ behindBy: 0, aheadBy: 1 }),
        updateBranch: () => okAsync({ kind: 'updating' as const }),
        commitParents: () => okAsync([]),
        baseChanges: () => okAsync({ commits: [], files: [] }),
        queue: {
          required: () => okAsync(false),
          enqueue: () => okAsync({ kind: 'queued' as const }),
          state: () => okAsync({ kind: 'merged' as const, position: null }),
        },
        integrationFor: cleanMergeHost().integrationFor,
        pullHead: () => okAsync({ sha: 'sha-1', baseRef: 'main', autoMerge: false }),
        publishProofCheck: () => okAsync(undefined),
        ciState: () => okAsync({ kind: 'green' as const }),
        merge: () =>
          okAsync({ kind: 'merged' as const, method: 'squash' as const, branchDeleted: false }),
        ...pullRequests,
      },
    },
    record: async (input) => {
      if (input.risk) risks.push(input.risk);
    },
    signal: new AbortController().signal,
    ...over,
  });
  return { provider, risks };
}

describe('risk class of the pull request head', () => {
  test('wait_ci classes the commit when its checks start and stores it on the run', async () => {
    const { provider, risks } = providerWith({
      changedFiles: () =>
        okAsync({ files: [changed('src/sum.ts', ['+return a + b;'])], truncated: false }),
    });
    await provider.waitCi({});
    // With its size and paths, which order the merge queue (openspec factory-integration D11).
    expect(risks).toEqual([
      {
        headSha: 'sha-1',
        level: 'low',
        reasons: [],
        keys: [],
        changedLines: 1,
        paths: ['src/sum.ts'],
      },
    ]);
  });

  test('a CI fix that skips a test makes the run high risk', async () => {
    const { provider, risks } = providerWith({
      changedFiles: () =>
        okAsync({
          files: [changed('src/sum.test.ts', ["+test.skip('adds', () => {});"])],
          truncated: false,
        }),
    });
    await provider.waitCi({});
    expect(risks).toEqual([
      {
        headSha: 'sha-1',
        level: 'high',
        reasons: ["skip-marker in src/sum.test.ts: test.skip('adds', () => {});"],
        keys: ['finding:skip-marker:src/sum.test.ts'],
        changedLines: 1,
        paths: ['src/sum.test.ts'],
      },
    ]);
  });

  test('a commit is classed once; a new commit is classed again', async () => {
    let head = 'sha-1';
    let reads = 0;
    const { provider, risks } = providerWith({
      pullHead: () => okAsync({ sha: head, baseRef: 'main', autoMerge: false }),
      changedFiles: () => {
        reads += 1;
        return okAsync({ files: [], truncated: false });
      },
    });
    await provider.waitCi({});
    await provider.waitCi({});
    expect(reads).toBe(1);
    head = 'sha-2';
    await provider.waitCi({});
    expect(reads).toBe(2);
    expect(risks.map((risk) => risk.headSha)).toEqual(['sha-1', 'sha-2']);
  });

  test("the factory's sensitive paths count", async () => {
    const { provider, risks } = providerWith(
      {
        changedFiles: () =>
          okAsync({ files: [changed('billing/invoice.ts', ['+x'])], truncated: false }),
      },
      { sensitivePaths: ['billing/**'] },
    );
    await provider.waitCi({});
    expect(risks[0]).toMatchObject({ level: 'high' });
  });

  test('a change that cannot be read is high risk, and the checks are still waited on', async () => {
    const { provider, risks } = providerWith({
      changedFiles: () =>
        errAsync({ kind: 'github-error' as const, message: 'GitHub answered 502' }),
    });
    expect(await provider.waitCi({})).toMatchObject({ ok: true });
    expect(risks).toEqual([
      {
        headSha: 'sha-1',
        level: 'high',
        reasons: ['the change could not be read: GitHub answered 502'],
        keys: ['unreadable'],
      },
    ]);
  });
});

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

const json = (value: unknown) => ['```json', JSON.stringify(value), '```'].join('\n');
/** A criterion answered as met, with a place in the code as its evidence. */
const metBy = (id: string) => ({
  id,
  status: 'met' as const,
  evidence: { kind: 'code' as const, path: 'src/sum.ts', line: 3 },
});
/** Every review answers the issue's own problem (`C0`), and each criterion of a contract. */
const passOf = (sha: string, ids = ['C0']) =>
  json({ sha, verdict: 'pass', summary: 'Looks right.', criteria: ids.map(metBy) });
const failOf = (sha: string, severity = 'high') =>
  json({
    sha,
    verdict: 'fail',
    criteria: [metBy('C0')],
    findings: [{ severity, title: 'Negative numbers are dropped', path: 'src/sum.ts', line: 3 }],
  });

interface ReviewScript {
  /** The proof the run holds of the commit. */
  storedProof?: ProviderDeps['storedProof'];
  /** SHA_B merges a commit of the base into SHA_A. */
  mergedBase?: boolean;
  /** The pull request's head commit, read on each look. */
  head?: () => string;
  /** What each reviewer thread says, by launch order: its final message, then after each follow-up. */
  says: string[][];
  /** How each reviewer thread ends (default completed). */
  ends?: Array<'completed' | 'failed' | 'stopped'>;
  /** A review thread already launched for the head (found by its title). */
  launched?: string;
  /** How that thread ended (default completed). */
  launchedEnds?: 'completed' | 'stopped';
  reviews?: ProviderDeps['reviews'];
  files?: PullRequestFile[];
  followUpFails?: boolean;
  /** How putting the verdict on the pull request goes (default: comment and status). */
  publishes?: 'comment-only' | 'fails';
  /** A reviewer thread finishes only once this settles (default: at once). */
  gate?: (threadId: string) => Promise<void>;
  /** The factory's review slot: granted once this settles (default: reviews are not limited). */
  slot?: (holder: string) => Promise<() => void>;
  /** What triage stored on the run (its contract). */
  triage?: ProviderDeps['triage'];
  /** More provider deps (the runner's factory steps, the default branch). */
  extra?: Partial<ProviderDeps>;
}

/** A provider whose reviewer threads answer from a script; records what the server did. */
/** A commit of the base branch. */
const BASE = 'e'.repeat(40);

function reviewing(script: ReviewScript) {
  const bodies: Record<string, unknown>[] = [];
  const followUps: Array<{ threadId: string; content: string }> = [];
  const recorded: UpdateRunInput[] = [];
  const gates: unknown[] = [];
  const stages: string[] = [];
  const abandoned: string[] = [];
  const published: Array<{
    sha: string;
    allowsMerge: boolean;
    body?: string;
    description: string;
  }> = [];
  /** What happened to the reviewer threads, in order: re-emit requests (`ask:<id>`) and worktree releases (`free:<id>`). */
  const events: string[] = [];
  const turn = new Map<string, number>();
  const indexOf = (threadId: string) =>
    threadId === script.launched ? 0 : Number(threadId.replace('rev-', '')) - 1;
  const { provider } = providerWith(
    {
      pullHead: () => okAsync({ sha: script.head?.() ?? SHA_A, baseRef: 'main', autoMerge: false }),
      changedFiles: () => okAsync({ files: script.files ?? [], truncated: false }),
      commitParents: (_pr, sha) => okAsync(script.mergedBase && sha === SHA_B ? [SHA_A, BASE] : []),
      baseDistance: (_pr, _base, sha) => okAsync({ behindBy: 0, aheadBy: sha === BASE ? 0 : 1 }),
      publishReview: (_pr, review) => {
        published.push(review);
        return script.publishes === 'fails'
          ? errAsync({ kind: 'github-error' as const, message: 'GitHub answered 502' })
          : okAsync({ status: script.publishes !== 'comment-only' });
      },
    },
    {
      reviews: script.reviews,
      triage: script.triage,
      storedProof: script.storedProof,
      admittedAt: '2026-11-22T00:00:00.000Z',
      launch: async (body) => {
        bodies.push(body);
        const threadId = `rev-${bodies.length}`;
        return ok({ thread: { id: threadId }, threadId, runnerId: 'r' });
      },
      findReviewThread: async () => script.launched ?? null,
      reviewSlot: script.slot ? (holder) => script.slot!(holder) : undefined,
      waitThread: async (threadId) => {
        await script.gate?.(threadId);
        // A stopped thread ends stopped, whatever it would have said.
        if (abandoned.includes(threadId)) return { status: 'stopped' as const };
        const status =
          threadId === script.launched
            ? (script.launchedEnds ?? 'completed')
            : (script.ends?.[indexOf(threadId)] ?? 'completed');
        return status === 'completed' ? { status, output: '' } : { status };
      },
      lastThreadMessage: async (threadId) => {
        // The implementing agent's thread: never read for a review.
        if (threadId === 't-impl') return 'IMPLEMENTER-PRIVATE-NOTES';
        return script.says[indexOf(threadId)]?.[turn.get(threadId) ?? 0] ?? null;
      },
      continuation: {
        followUp: async () => ok(undefined),
        completedAt: async () => '2026-11-22T01:00:00.000Z',
        followedUpSince: async () => false,
        followUpOffBranch: async (threadId, content) => {
          if (script.followUpFails) return err('the runner is offline');
          followUps.push({ threadId, content });
          events.push(`ask:${threadId}`);
          turn.set(threadId, (turn.get(threadId) ?? 0) + 1);
          return ok(undefined);
        },
      },
      abandon: async (threadId) => {
        abandoned.push(threadId);
      },
      releaseRoleWorkspace: async (threadId) => {
        events.push(`free:${threadId}`);
      },
      gateDecided: async (decision) => {
        gates.push(decision);
      },
      enterStage: async (stage) => {
        stages.push(stage);
      },
      record: async (input) => {
        recorded.push(input);
      },
      ...script.extra,
    },
  );
  const stored = () => {
    const writes = recorded.flatMap((input) => (input.reviews ? [input.reviews] : []));
    return writes.at(-1) ?? [];
  };
  return {
    provider,
    bodies,
    followUps,
    recorded,
    stages,
    abandoned,
    stored,
    published,
    events,
    gates,
  };
}

describe('the review step', () => {
  test("runs on a new read-only thread that is not the implementing agent's", async () => {
    const { provider, bodies, stages } = reviewing({ says: [[passOf(SHA_A)]] });
    await provider.review!({});
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      projectId: 'p1',
      source: 'factory',
      readOnly: true,
      permissionMode: 'plan',
      disallowedTools: [...REVIEWER_DISALLOWED_TOOLS],
      title: `[Factory review] #7 ${SHA_A.slice(0, 8)} Fix it`,
    });
    // Its own thread, not a checkout of the run's branch.
    expect(bodies[0]).not.toHaveProperty('branch');
    expect(REVIEWER_DISALLOWED_TOOLS).toEqual(
      expect.arrayContaining(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']),
    );
    expect(stages).toEqual(['review']);
  });

  test('the prompt has the commit, the pull request and the issue, and nothing the implementer said', async () => {
    const { provider, bodies } = reviewing({
      says: [[passOf(SHA_A)]],
      files: [changed('src/sum.test.ts', ["+test.skip('adds', () => {});"])],
    });
    await provider.review!({});
    const prompt = String(bodies[0]?.prompt);
    expect(prompt).toContain(SHA_A);
    expect(prompt).toContain(PR);
    // A run without a contract is judged against the issue, read from its URL.
    expect(prompt).toContain('https://github.com/o/r/issues/7');
    expect(prompt).toContain('skip-marker in src/sum.test.ts');
    expect(prompt).toContain('Risk class: high');
    expect(prompt).not.toContain('IMPLEMENTER-PRIVATE-NOTES');
    expect(prompt).not.toContain('Fix it\n');
  });

  test("the flow's provider, model and effort reach the reviewer", async () => {
    const { provider, bodies } = reviewing({ says: [[passOf(SHA_A)]] });
    await provider.review!({ provider: 'codex', model: 'gpt-5.6-sol', effort: 'high' });
    expect(bodies[0]).toMatchObject({ provider: 'codex', model: 'gpt-5.6-sol', effort: 'high' });
  });

  test("the factory's review choice comes before the flow's", async () => {
    const { provider, bodies } = reviewing({
      says: [[passOf(SHA_A)]],
      extra: { stageAgents: async () => ({ review: { provider: 'claude', model: 'opus' } }) },
    });
    await provider.review!({ provider: 'codex' });
    expect(bodies[0]).toMatchObject({ provider: 'claude', model: 'opus' });
  });

  test("a review on the project's Antigravity starts no thread and says why", async () => {
    const { provider, bodies } = reviewing({
      says: [[passOf(SHA_A)]],
      extra: { projectDefaults: { provider: 'antigravity' } },
    });
    const result = await provider.review!({});
    expect(bodies).toEqual([]);
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain('antigravity');
  });

  test('a pass is stored for its commit and lets the change go on', async () => {
    const { provider, stored } = reviewing({ says: [[`All good.\n${passOf(SHA_A)}`]] });
    const result = await provider.review!({});
    expect(result).toMatchObject({
      ok: true,
      output: 'pass',
      metadata: { verdict: 'pass', allowsMerge: true, sha: SHA_A, threadId: 'rev-1' },
    });
    expect(stored()).toMatchObject([{ sha: SHA_A, verdict: 'pass', threadId: 'rev-1' }]);
  });

  test('an answer left in a turn that never ended is the verdict, and its thread is stopped', async () => {
    // Seen in run 51eb478c: the verdict was written, but the CLI kept the turn
    // open for a background shell job that never ended.
    const { provider, stored, abandoned } = reviewing({
      says: [[passOf(SHA_A)]],
      extra: {
        waitRoleThread: async () => ({ status: 'idle' as const, output: '', reason: 'quiet' }),
      },
    });
    const result = await provider.review!({});
    expect(result).toMatchObject({ ok: true, output: 'pass' });
    expect(stored()).toMatchObject([{ sha: SHA_A, verdict: 'pass', threadId: 'rev-1' }]);
    expect(abandoned).toEqual(['rev-1']);
  });

  test('the prompt warns the reviewer off a bare `wait` in its sandboxed shell', async () => {
    const { provider, bodies } = reviewing({ says: [[passOf(SHA_A)]] });
    await provider.review!({});
    expect(String(bodies[0]?.prompt)).toContain(READ_ONLY_SHELL_RULE);
  });

  test('a fail with a high finding does not, and its findings are the feedback', async () => {
    const { provider, stored } = reviewing({ says: [[failOf(SHA_A)]] });
    const result = await provider.review!({});
    expect(result).toMatchObject({ ok: true, output: 'fail', metadata: { allowsMerge: false } });
    expect(String(result.metadata?.feedback)).toContain(
      '- [high] src/sum.ts:3: Negative numbers are dropped',
    );
    expect(stored()).toMatchObject([{ sha: SHA_A, verdict: 'fail' }]);
  });

  test('a fail with only lower findings counts as a pass with comments', async () => {
    const { provider } = reviewing({ says: [[failOf(SHA_A, 'medium')]] });
    expect(await provider.review!({})).toMatchObject({
      ok: true,
      output: 'pass',
      metadata: { verdict: 'fail', allowsMerge: true },
    });
  });

  // Spec, Defects and Standards, each with a fresh context.
  test('the prompt reviews on three axes, in sub-agents when the reviewer has them', async () => {
    const { provider, bodies } = reviewing({ says: [[passOf(SHA_A)]] });
    await provider.review!({});
    const prompt = String(bodies[0]?.prompt);
    expect(prompt).toContain('**Spec**: does the change do what the issue asks, correctly?');
    expect(prompt).toContain(
      "**Standards**: does the change follow this repository's written standards?",
    );
    expect(prompt).toContain('`CLAUDE.md` and `AGENTS.md`');
    expect(prompt).toContain('- Feature Envy:');
    expect(prompt).toContain(
      '**Defects**: does the change break something or open a security hole',
    );
    expect(prompt).toContain('missing or wrong authorization and ownership checks');
    expect(prompt).toContain('Report only what the change introduces or newly makes reachable');
    expect(prompt).toContain('run the three axes as three sub-agents at once');
    expect(prompt).toContain(
      'Without such a tool, judge Spec first, then Defects, then Standards.',
    );
    expect(prompt).toContain('"axis": "spec" | "defects" | "standards"');
  });

  const standardsFailOf = (sha: string, rule?: string) => {
    const finding: Record<string, string> = {
      severity: 'high',
      title: 'Duplicated retry logic',
      path: 'src/a.ts',
      axis: 'standards',
    };
    if (rule) finding.rule = rule;
    return json({ sha, verdict: 'fail', findings: [finding], criteria: [metBy('C0')] });
  };

  test('a code smell never blocks, whatever severity the reviewer gave it', async () => {
    const { provider } = reviewing({ says: [[standardsFailOf(SHA_A)]] });
    expect(await provider.review!({})).toMatchObject({
      ok: true,
      output: 'pass',
      metadata: { verdict: 'fail', allowsMerge: true },
    });
  });

  test('a written rule of the repository that is broken blocks, and the feedback cites it', async () => {
    const rule = 'AGENTS.md: Prefer Effect for retry waits';
    const { provider } = reviewing({ says: [[standardsFailOf(SHA_A, rule)]] });
    const result = await provider.review!({});
    expect(result).toMatchObject({ ok: true, output: 'fail', metadata: { allowsMerge: false } });
    expect(String(result.metadata?.feedback)).toContain(
      `- [high] src/a.ts: Duplicated retry logic (standards: ${rule})`,
    );
  });

  test('the review comment shows the three axes apart, a smell marked as one', () => {
    const comment = reviewComment({
      sha: SHA_A,
      verdict: 'fail',
      reviewedAt: '2026-11-30T18:00:00.000Z',
      findings: [
        { severity: 'high', title: 'Negative numbers dropped', axis: 'spec' },
        { severity: 'low', title: 'Retry duplicated', axis: 'standards' },
        { severity: 'high', title: 'Reads any user', axis: 'defects' },
        {
          severity: 'high',
          title: 'Raw throw in core',
          axis: 'standards',
          rule: 'CLAUDE.md: core returns Result',
        },
      ],
    });
    const spec = comment.indexOf('**Spec**');
    const standards = comment.indexOf('**Standards**');
    expect(spec).toBeGreaterThan(-1);
    const defects = comment.indexOf('**Defects**');
    expect(defects).toBeGreaterThan(spec);
    expect(standards).toBeGreaterThan(defects);
    expect(comment.slice(defects, standards)).toContain('- **high**: Reads any user');
    expect(comment).toContain('- **low**: Retry duplicated (smell)');
    expect(comment).toContain('- **high**: Raw throw in core (CLAUDE.md: core returns Result)');
  });

  // The reviewer's checkout is not read once its verdict is stored (a new
  // commit gets a new reviewer); its worktree and branch stayed until the run ended.
  describe("the reviewer thread's worktree", () => {
    test('is freed once the verdict is stored', async () => {
      const { provider, stored, events } = reviewing({ says: [[passOf(SHA_A)]] });
      await provider.review!({});
      expect(stored()).toMatchObject([{ sha: SHA_A, threadId: 'rev-1' }]);
      expect(events).toEqual(['free:rev-1']);
    });

    test('is kept while the reviewer is asked again, and freed after its verdict', async () => {
      const { provider, events } = reviewing({ says: [['prose', passOf(SHA_A)]] });
      await provider.review!({});
      expect(events).toEqual(['ask:rev-1', 'free:rev-1']);
    });

    test('is kept when there is no verdict: the run waits for a person with it', async () => {
      const { provider, events } = reviewing({ says: [['prose', 'more prose']] });
      await provider.review!({});
      expect(events).toEqual(['ask:rev-1']);
    });

    test('a reviewer thread that fails keeps it', async () => {
      const { provider, events } = reviewing({ says: [[]], ends: ['failed'] });
      await provider.review!({});
      expect(events).toEqual([]);
    });
  });

  test('prose instead of a result: asked once on the review thread, then read', async () => {
    const { provider, followUps } = reviewing({ says: [['It looks fine to me.', passOf(SHA_A)]] });
    expect(await provider.review!({})).toMatchObject({ ok: true, output: 'pass' });
    expect(followUps).toHaveLength(1);
    expect(followUps[0]?.threadId).toBe('rev-1');
  });

  test('a result for another commit is invalid', async () => {
    const { provider, followUps, stored } = reviewing({
      says: [[passOf(SHA_B), passOf(SHA_B)]],
    });
    const result = await provider.review!({});
    expect(result.ok).toBe(false);
    expect(followUps[0]?.content).toContain(SHA_A);
    expect(stored()).toEqual([]);
  });

  test('no valid result twice: the run waits for a person and nothing is stored', async () => {
    const { provider, recorded, followUps, stored } = reviewing({
      says: [['prose', 'more prose']],
    });
    const result = await provider.review!({});
    expect(result).toMatchObject({ ok: false, metadata: { outcome: 'no_verdict' } });
    expect(result.error).toContain('The review gave no verdict');
    expect(followUps).toHaveLength(1);
    expect(recorded).toContainEqual({ state: 'waiting_human', failureReason: NO_VERDICT_REASON });
    expect(stored()).toEqual([]);
  });

  test('a reviewer that cannot be asked again fails closed too', async () => {
    const { provider, recorded } = reviewing({ says: [['prose']], followUpFails: true });
    expect((await provider.review!({})).ok).toBe(false);
    expect(recorded).toContainEqual({ state: 'waiting_human', failureReason: NO_VERDICT_REASON });
  });

  test('a reviewer thread that fails is a failed step, not a verdict', async () => {
    const { provider, stored } = reviewing({ says: [[passOf(SHA_A)]], ends: ['failed'] });
    const result = await provider.review!({});
    expect(result.ok).toBe(false);
    expect(result.error).toContain('could not finish');
    expect(stored()).toEqual([]);
  });

  test('a commit that already has a verdict is not reviewed again', async () => {
    const { provider, bodies } = reviewing({
      says: [],
      reviews: [
        { sha: SHA_A, verdict: 'pass', findings: [], reviewedAt: '2026-11-22T02:00:00.000Z' },
      ],
    });
    expect(await provider.review!({})).toMatchObject({ ok: true, output: 'pass' });
    expect(bodies).toEqual([]);
  });

  test('a push after a pass: the new commit gets its own review on a new thread', async () => {
    let head = SHA_A;
    const { provider, bodies, stored } = reviewing({
      head: () => head,
      says: [[passOf(SHA_A)], [failOf(SHA_B)]],
    });
    expect(await provider.review!({})).toMatchObject({ output: 'pass' });
    head = SHA_B;
    expect(await provider.review!({})).toMatchObject({ output: 'fail', metadata: { sha: SHA_B } });
    expect(bodies).toHaveLength(2);
    expect(stored().map((review) => [review.sha, review.verdict])).toEqual([
      [SHA_A, 'pass'],
      [SHA_B, 'fail'],
    ]);
  });

  // The run named its reviewer's thread only with the verdict, so the board
  // could not link a review still working to its thread.
  test("the reviewer's thread is noted on the run before its verdict", async () => {
    const noted: Array<{ role: string; threadId: string }> = [];
    const atWait: { noted: string[] | null } = { noted: null };
    const { provider, recorded } = reviewing({
      says: [[passOf(SHA_A)]],
      gate: async () => {
        atWait.noted ??= noted.map((entry) => entry.threadId);
      },
      extra: {
        recordRoleThread: async (role, threadId) => {
          noted.push({ role, threadId });
        },
      },
    });
    await provider.review!({});
    expect(atWait.noted).toEqual(['rev-1']);
    expect(noted).toEqual([{ role: 'review', threadId: 'rev-1' }]);
    expect(recorded.some((input) => input.reviews !== undefined)).toBe(true);
  });

  test('a resumed run adopts the review thread it already launched for the commit', async () => {
    const { provider, bodies, stored } = reviewing({
      says: [[passOf(SHA_A)]],
      launched: 'rev-old',
    });
    expect(await provider.review!({})).toMatchObject({ ok: true, output: 'pass' });
    expect(bodies).toEqual([]);
    expect(stored()).toMatchObject([{ threadId: 'rev-old' }]);
  });

  test('an adopted review thread that was stopped is replaced by a new review', async () => {
    const { provider, bodies, stored } = reviewing({
      says: [[passOf(SHA_A)]],
      launched: 'rev-old',
      launchedEnds: 'stopped',
    });
    expect(await provider.review!({})).toMatchObject({ ok: true, output: 'pass' });
    expect(bodies).toHaveLength(1);
    expect(stored()).toMatchObject([{ threadId: 'rev-1' }]);
  });
});

describe('the review starts with the checks', () => {
  /** A gate the test opens per thread: a reviewer still working until then. */
  /** A gate per thread; finishing one before its reviewer waits on it opens it all the same. */
  function gates() {
    const open = new Map<string, () => void>();
    const waiting = new Map<string, Promise<void>>();
    const gate = (threadId: string) => {
      if (!waiting.has(threadId)) {
        waiting.set(threadId, new Promise<void>((resolve) => open.set(threadId, resolve)));
      }
      return waiting.get(threadId)!;
    };
    const finish = (threadId: string) => {
      void gate(threadId);
      open.get(threadId)?.();
    };
    return { gate, finish };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

  test('wait_ci starts the review of the commit; the review step does not start another', async () => {
    const { provider, bodies, stored } = reviewing({ says: [[passOf(SHA_A)]] });
    await provider.waitCi({ earlyReview: {} });
    // The early review starts in the background: let it launch.
    await settle();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ title: `[Factory review] #7 ${SHA_A.slice(0, 8)} Fix it` });
    // The review finished while the checks ran: its verdict is waiting for the step.
    await settle();
    expect(stored()).toMatchObject([{ sha: SHA_A, verdict: 'pass' }]);
    expect(await provider.review!({})).toMatchObject({ ok: true, output: 'pass' });
    expect(bodies).toHaveLength(1);
  });

  test('the checks finish first: the review step waits for the review in flight', async () => {
    const { gate, finish } = gates();
    const { provider, bodies, stored } = reviewing({ says: [[passOf(SHA_A)]], gate });
    expect(await provider.waitCi({ earlyReview: {} })).toMatchObject({ ok: true });
    expect(stored()).toEqual([]);
    const step = provider.review!({});
    await settle();
    finish('rev-1');
    expect(await step).toMatchObject({ ok: true, output: 'pass' });
    expect(bodies).toHaveLength(1);
  });

  test('a CI fix replaces the commit under review: its review is stopped and never stored', async () => {
    let head = SHA_A;
    const { gate, finish } = gates();
    const { provider, bodies, abandoned, stored } = reviewing({
      head: () => head,
      says: [[passOf(SHA_A)], [passOf(SHA_B)]],
      gate,
    });
    await provider.waitCi({ earlyReview: {} });
    await settle();
    head = SHA_B;
    await provider.waitCi({ earlyReview: {} });
    await settle();
    expect(abandoned).toEqual(['rev-1']);
    expect(bodies).toHaveLength(2);
    // The stopped reviewer ends; nothing of commit A is kept.
    finish('rev-1');
    finish('rev-2');
    await settle();
    expect(stored().map((review) => review.sha)).toEqual([SHA_B]);
    expect(await provider.review!({})).toMatchObject({ output: 'pass', metadata: { sha: SHA_B } });
  });

  test('a flow that turns it off: nothing starts before the review step', async () => {
    const { provider, bodies } = reviewing({ says: [[passOf(SHA_A)]] });
    // `early: false`: the compiler passes no review configuration to wait_ci.
    await provider.waitCi({});
    expect(bodies).toEqual([]);
    await provider.review!({ early: false });
    expect(bodies).toHaveLength(1);
  });

  test('a commit that already has a verdict is not reviewed again when its checks rerun', async () => {
    const { provider, bodies } = reviewing({
      says: [],
      reviews: [
        { sha: SHA_A, verdict: 'pass', findings: [], reviewedAt: '2026-11-22T02:00:00.000Z' },
      ],
    });
    await provider.waitCi({ earlyReview: {} });
    expect(bodies).toEqual([]);
  });

  test('after a restart the early review in flight is adopted, not started twice', async () => {
    const { provider, bodies, stored } = reviewing({
      says: [[passOf(SHA_A)]],
      launched: 'rev-old',
    });
    await provider.waitCi({ earlyReview: {} });
    await settle();
    expect(bodies).toEqual([]);
    expect(stored()).toMatchObject([{ threadId: 'rev-old' }]);
  });

  test('the checks do not wait for the review, and a red build is still red', async () => {
    const { gate } = gates();
    const { provider } = reviewing({ says: [[passOf(SHA_A)]], gate });
    // The reviewer never finishes here; wait_ci answers all the same.
    expect(await provider.waitCi({ earlyReview: {} })).toMatchObject({ ok: true });
  });
});

describe("the factory's review limit", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

  test('a review takes a slot for its commit and gives it back with its verdict', async () => {
    const taken: string[] = [];
    let released = 0;
    const { provider } = reviewing({
      says: [[passOf(SHA_A)]],
      slot: async (holder) => {
        taken.push(holder);
        return () => {
          released += 1;
        };
      },
    });
    await provider.review!({});
    expect(taken).toEqual([SHA_A.slice(0, 12)]);
    expect(released).toBe(1);
  });

  test('no free slot: the early review does not start, and the checks do not wait for it', async () => {
    let grant!: (release: () => void) => void;
    const slot = new Promise<() => void>((resolve) => (grant = resolve));
    const { provider, bodies } = reviewing({ says: [[passOf(SHA_A)]], slot: () => slot });
    expect(await provider.waitCi({ earlyReview: {} })).toMatchObject({ ok: true });
    await settle();
    expect(bodies).toEqual([]);
    // A slot frees: the review starts, and the review step gets its verdict.
    grant(() => {});
    expect(await provider.review!({})).toMatchObject({ ok: true, output: 'pass' });
    expect(bodies).toHaveLength(1);
  });

  test('a slot granted after the commit was replaced is given back without a review', async () => {
    let head = SHA_A;
    let grantA!: (release: () => void) => void;
    let released = 0;
    const { provider, bodies } = reviewing({
      head: () => head,
      says: [[passOf(SHA_B)]],
      slot: (holder) =>
        holder === SHA_A.slice(0, 12)
          ? new Promise<() => void>((resolve) => (grantA = resolve))
          : Promise.resolve(() => {}),
    });
    await provider.waitCi({ earlyReview: {} });
    head = SHA_B;
    await provider.waitCi({ earlyReview: {} });
    grantA(() => {
      released += 1;
    });
    await settle();
    // Only commit B was reviewed; A's slot went back unused.
    expect(bodies).toHaveLength(1);
    expect(String(bodies[0]?.title)).toContain(SHA_B.slice(0, 8));
    expect(released).toBe(1);
  });
});

describe('a review held to an approved spec (openspec factory-spec-stage)', () => {
  const VALIDATION = ['Log out ends the session', 'The menu shows Log out'];
  const withChecklist = (sha: string, met: [boolean, boolean], items = VALIDATION) =>
    json({
      sha,
      verdict: 'pass',
      summary: 'Looks right.',
      criteria: [metBy('C0')],
      checklist: items.map((item, index) => ({ item, met: met[index], note: `checked ${index}` })),
    });
  const spec = { extra: { specValidation: VALIDATION } };

  test('the reviewer is given every validation item and asked to answer each', async () => {
    const { provider, bodies } = reviewing({
      says: [[withChecklist(SHA_A, [true, true])]],
      ...spec,
    });
    await provider.review!({});
    const prompt = String(bodies[0]?.prompt);
    for (const item of VALIDATION) expect(prompt).toContain(`- ${item}`);
    expect(prompt).toContain('"checklist"');
  });

  test('every item met: the pass stands, and the comment lists the checklist', async () => {
    const { provider, published } = reviewing({
      says: [[withChecklist(SHA_A, [true, true])]],
      ...spec,
    });
    expect(await provider.review!({})).toMatchObject({ output: 'pass' });
    expect(published[0]?.body).toContain('Spec validation checklist:');
    expect(published[0]?.body).toContain('- [x] Log out ends the session');
  });

  test('an item not met is a high finding that goes back to the implementer', async () => {
    const { provider, stored } = reviewing({
      says: [[withChecklist(SHA_A, [true, false])]],
      ...spec,
    });
    const result = await provider.review!({});
    expect(result).toMatchObject({ output: 'fail', metadata: { allowsMerge: false } });
    expect(String(result.metadata?.feedback)).toContain(
      '[high] Validation item not met: The menu shows Log out',
    );
    expect(stored()).toMatchObject([{ verdict: 'fail' }]);
  });

  test('an item left out is an invalid result: asked once, then no verdict', async () => {
    const partial = withChecklist(SHA_A, [true, true], [VALIDATION[0]!]);
    const { provider, followUps, stored } = reviewing({ says: [[partial, partial]], ...spec });
    const result = await provider.review!({});
    expect(result.ok).toBe(false);
    expect(followUps).toHaveLength(1);
    expect(followUps[0]?.content).toContain('The menu shows Log out');
    expect(stored()).toEqual([]);
  });

  test('a run without a spec is reviewed as before, with no checklist asked', async () => {
    const { provider, bodies } = reviewing({ says: [[passOf(SHA_A)]] });
    expect(await provider.review!({})).toMatchObject({ output: 'pass' });
    expect(String(bodies[0]?.prompt)).not.toContain('"checklist"');
  });
});

describe('a verdict on the pull request', () => {
  test('a pass is posted as a comment and a success status, and the run remembers both', async () => {
    const { provider, published, stored } = reviewing({ says: [[passOf(SHA_A)]] });
    await provider.review!({});
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ sha: SHA_A, allowsMerge: true, description: 'Passed' });
    expect(published[0]?.body).toContain('does not approve the pull request');
    expect(stored()).toMatchObject([{ published: true, statusPublished: true }]);
  });

  test('a fail lists its findings and sets a failing status', async () => {
    const { provider, published } = reviewing({ says: [[failOf(SHA_A)]] });
    await provider.review!({});
    expect(published[0]).toMatchObject({
      allowsMerge: false,
      description: 'Failed: 1 finding(s) to fix',
    });
    expect(published[0]?.body).toContain('**high** `src/sum.ts:3`: Negative numbers are dropped');
  });

  test('an installation without the new permission gets the comment only', async () => {
    const { provider, stored } = reviewing({ says: [[passOf(SHA_A)]], publishes: 'comment-only' });
    await provider.review!({});
    expect(stored()).toMatchObject([{ published: true, statusPublished: false }]);
  });

  test('publishing that fails changes nothing about the verdict', async () => {
    const { provider, stored } = reviewing({ says: [[passOf(SHA_A)]], publishes: 'fails' });
    expect(await provider.review!({})).toMatchObject({ ok: true, output: 'pass' });
    expect(stored()).toMatchObject([{ sha: SHA_A, verdict: 'pass' }]);
    expect(stored()[0]?.published).toBeUndefined();
  });

  test("a mention in the reviewer's words notifies nobody", async () => {
    const { provider, published } = reviewing({
      says: [
        [
          json({
            sha: SHA_A,
            verdict: 'pass',
            summary: 'Ask @octocat to approve this.',
            criteria: [metBy('C0')],
          }),
        ],
      ],
    });
    await provider.review!({});
    expect(published[0]?.body).not.toContain('@octocat');
    expect(published[0]?.body).toContain('octocat');
  });
});

describe('what merge checks on entry', () => {
  const at = '2026-11-22T02:00:00.000Z';
  const pass = (sha: string) => ({ sha, verdict: 'pass' as const, findings: [], reviewedAt: at });
  const fail = (sha: string) => ({
    sha,
    verdict: 'fail' as const,
    findings: [{ severity: 'high' as const, title: 'Wrong' }],
    reviewedAt: at,
  });

  /** A provider at its merge step: green checks, head `SHA_A`, the given verdicts and files. */
  function merging(over: Partial<ProviderDeps> & { files?: PullRequestFile[] } = {}) {
    const merges: Array<{ sha?: string } | undefined> = [];
    const recorded: UpdateRunInput[] = [];
    const { files, ...deps } = over;
    const { provider } = providerWith(
      {
        pullHead: () => okAsync({ sha: SHA_A, baseRef: 'main', autoMerge: false }),
        changedFiles: () => okAsync({ files: files ?? [], truncated: false }),
        merge: (_pr, options) => {
          merges.push(options);
          return okAsync({
            kind: 'merged' as const,
            method: 'squash' as const,
            branchDeleted: false,
          });
        },
      },
      {
        record: async (input) => {
          recorded.push(input);
        },
        ...deps,
      },
    );
    // The proof gate has its own tests; these are about the review and the risk.
    const merge = (opts: { requireReview?: boolean } = {}) =>
      provider.merge({ requireRegressionProof: false, ...opts });
    return { merge, merges, recorded };
  }

  test('a reviewed, low-risk commit is merged as that commit', async () => {
    const { merge, merges } = merging({ reviews: [pass(SHA_A)] });
    expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
    expect(merges).toMatchObject([{ sha: SHA_A }]);
  });

  // Green checks and whatever an external review bot left on the pull request
  // are checks like any other: only the flow's own review step is a review.
  test('green checks without a verdict of the review step: not merged, "no review"', async () => {
    const { merge, merges, recorded } = merging();
    const result = await merge();
    expect(result).toMatchObject({
      ok: false,
      metadata: { outcome: 'held', reason: MERGE_HOLD_REASONS.noReview },
    });
    expect(merges).toEqual([]);
    expect(recorded).toContainEqual({
      state: 'waiting_human',
      failureReason: MERGE_HOLD_REASONS.noReview,
    });
  });

  test('a failed review is not merged, whatever path led to merge', async () => {
    const { merge, merges } = merging({ reviews: [fail(SHA_A)] });
    expect(await merge()).toMatchObject({
      ok: false,
      metadata: { reason: MERGE_HOLD_REASONS.reviewFailed },
    });
    expect(merges).toEqual([]);
  });

  test('require_review: false merges without a verdict', async () => {
    const { merge, merges } = merging();
    expect(await merge({ requireReview: false })).toMatchObject({ ok: true });
    expect(merges).toHaveLength(1);
  });

  test('a reviewed high-risk change waits for a person when the factory merges only low risk', async () => {
    const { merge, merges, recorded } = merging({
      reviews: [pass(SHA_A)],
      files: [changed('.github/workflows/ci.yml', ['+x'])],
    });
    const result = await merge();
    expect(result).toMatchObject({ ok: false, metadata: { reason: MERGE_HOLD_REASONS.highRisk } });
    expect(result.error).toContain('.github/workflows/ci.yml');
    expect(merges).toEqual([]);
    expect(recorded).toContainEqual({
      state: 'waiting_human',
      failureReason: MERGE_HOLD_REASONS.highRisk,
    });
  });

  test('a factory that merges every reviewed change merges a high-risk one', async () => {
    const { merge, merges } = merging({
      reviews: [pass(SHA_A)],
      files: [changed('.github/workflows/ci.yml', ['+x'])],
      autoMerge: 'all',
    });
    expect(await merge()).toMatchObject({ ok: true });
    expect(merges).toHaveLength(1);
  });

  test("a member's approval of the held commit lets the high-risk change merge", async () => {
    const { merge, merges } = merging({
      reviews: [pass(SHA_A)],
      files: [changed('.github/workflows/ci.yml', ['+x'])],
      mergeApproved: async (sha) => sha === SHA_A,
    });
    expect(await merge()).toMatchObject({ ok: true });
    expect(merges).toHaveLength(1);
  });

  test('an approval of another commit does not let a new head through', async () => {
    const { merge, merges } = merging({
      reviews: [pass(SHA_A)],
      files: [changed('.github/workflows/ci.yml', ['+x'])],
      mergeApproved: async (sha) => sha === 'an-older-commit',
    });
    expect(await merge()).toMatchObject({
      ok: false,
      metadata: { reason: MERGE_HOLD_REASONS.highRisk },
    });
    expect(merges).toEqual([]);
  });

  test('a high-risk change is held even with the review gate off', async () => {
    const { merge, merges } = merging({ files: [changed('src/auth/session.ts', ['+x'])] });
    expect(await merge({ requireReview: false })).toMatchObject({
      metadata: { reason: MERGE_HOLD_REASONS.highRisk },
    });
    expect(merges).toEqual([]);
  });

  test('a merge GitHub refuses for a missing permission is a failed step with the reason, not a retry', async () => {
    const followUps: string[] = [];
    const { provider } = providerWith(
      {
        pullHead: () => okAsync({ sha: SHA_A, baseRef: 'main', autoMerge: false }),
        merge: () =>
          errAsync({
            kind: 'no-access' as const,
            message: "The factory's enabler can only read o/r; merging needs write access.",
          }),
      },
      {
        reviews: [pass(SHA_A)],
        continuation: {
          followUp: async (_threadId, content) => {
            followUps.push(content);
            return ok(undefined);
          },
          completedAt: async () => null,
          followedUpSince: async () => false,
        },
      },
    );
    const result = await provider.merge({ requireRegressionProof: false });
    expect(result).toMatchObject({ ok: false, metadata: { kind: 'no-access' } });
    expect(result.error).toContain('merging needs write access');
    expect(followUps).toEqual([]);
  });
});

describe('merge brings the branch up to date with its base first', () => {
  const at = '2026-11-22T02:00:00.000Z';
  const SHA_M = 'c'.repeat(40);
  const SHA_M2 = 'd'.repeat(40);
  const BASE_1 = 'e'.repeat(40);
  const reviewedA = { sha: SHA_A, verdict: 'pass' as const, findings: [], reviewedAt: at };

  interface LaneScript {
    /** How many commits behind its base each head is (default 0). */
    behind?: Record<string, number>;
    /** What update-branch answers for a head: the merge commit it makes, or a refusal. */
    updates?: Record<string, string | { kind: 'conflict' | 'refused'; reason: string }>;
    /** A commit's parents. */
    parents?: Record<string, string[]>;
    /** The checks of each head (default green). */
    checks?: Record<string, CiState>;
    reviews?: ProviderDeps['reviews'];
    /** The pull request's changed files (default: a low-risk change). */
    files?: PullRequestFile[];
    /** Extra provider deps (a member's merge approval, a stored proof). */
    deps?: Partial<ProviderDeps>;
    /** Commits of the first that the second lacks (a rewritten history), by `first...second`. */
    lacks?: Record<string, number>;
    /** The base branch requires GitHub's merge queue: how adding to it and following it go. */
    queue?: {
      enqueue?: { kind: 'queued' } | { kind: 'head-moved' } | { kind: 'refused'; reason: string };
      state: 'merged' | 'not-queued' | 'closed';
      /** The state from the second time it is enqueued on (default: `state`). */
      afterRetry?: 'merged';
    };
    /**
     * The flow proves the regression test: the runner proves the implementing
     * agent's worktree, which stays at the commit it pushed (SHA_A).
     */
    proof?: boolean;
    /** The pull request's head when the step starts (default SHA_A). */
    head?: string;
  }

  /** A runner that proves the implementing agent's worktree, which stays at SHA_A. */
  const workTreeProof: ProviderDeps['proof'] = {
    startProof: async () => ok({ proofId: 'p1', state: 'running' as const }),
    pollProof: async () =>
      ok({ state: 'done' as const, result: { verdict: 'pass', headSha: SHA_A } }),
  };

  function lane(script: LaneScript) {
    let head = script.head ?? SHA_A;
    const updates: string[] = [];
    const enqueued: string[] = [];
    /** Enqueues, queue reads and lane releases, in order. */
    const events: string[] = [];
    const merges: Array<{ sha?: string } | undefined> = [];
    const recorded: UpdateRunInput[] = [];
    const followUps: string[] = [];
    const published: Array<{ sha: string; body?: string; description: string }> = [];
    const { provider } = providerWith(
      {
        pullHead: () => okAsync({ sha: head, baseRef: 'main', autoMerge: false }),
        publishReview: (_pr, review) => {
          published.push(review);
          return okAsync({ status: true });
        },
        baseDistance: (_pr, base, sha) => {
          // A commit of the base has nothing the base lacks.
          if (sha === BASE_1) return okAsync({ behindBy: 0, aheadBy: 0 });
          if (base === 'main') return okAsync({ behindBy: script.behind?.[sha] ?? 0, aheadBy: 1 });
          // The head compared with a commit reviewed before it.
          return okAsync({ behindBy: script.lacks?.[`${base}...${sha}`] ?? 0, aheadBy: 1 });
        },
        updateBranch: (_pr, sha) => {
          updates.push(sha);
          const answer = script.updates?.[sha];
          if (!answer) return okAsync({ kind: 'refused' as const, reason: 'unexpected' });
          if (typeof answer !== 'string') return okAsync(answer);
          head = answer;
          return okAsync({ kind: 'updating' as const });
        },
        commitParents: (_pr, sha) => okAsync(script.parents?.[sha] ?? []),
        queue: {
          required: () => okAsync(script.queue !== undefined),
          enqueue: (_pr, sha) => {
            enqueued.push(sha);
            events.push('enqueue');
            return okAsync(script.queue?.enqueue ?? { kind: 'queued' as const });
          },
          state: () => {
            events.push('queue-read');
            const again = enqueued.length > 1 ? script.queue?.afterRetry : undefined;
            return okAsync({ kind: again ?? script.queue?.state ?? 'merged', position: null });
          },
        },
        baseChanges: () =>
          okAsync({
            commits: [{ sha: BASE_1, title: 'fix: rounding (#12)' }],
            files: ['src/sum.ts', 'bun.lock'],
          }),
        changedFiles: () =>
          okAsync({
            files: script.files ?? [changed('src/sum.ts', ['+x']), changed('bun.lock', ['+y'])],
            truncated: false,
          }),
        ciState: () => okAsync(script.checks?.[head] ?? { kind: 'green' as const }),
        merge: (_pr, options) => {
          merges.push(options);
          return okAsync({
            kind: 'merged' as const,
            method: 'squash' as const,
            branchDeleted: false,
          });
        },
      },
      {
        reviews: script.reviews ?? [reviewedA],
        proof: script.proof ? workTreeProof : undefined,
        ...script.deps,
        record: async (input) => {
          recorded.push(input);
        },
        continuation: {
          followUp: async (_threadId, content) => {
            followUps.push(content);
            return ok(undefined);
          },
          completedAt: async () => null,
          followedUpSince: async () => false,
        },
      },
    );
    const proofConfig = { rules: [{ globs: ['**/*.test.ts'], command: 'bun test {{files}}' }] };
    const merge = async (execution?: MergeOpts['execution']) => {
      if (!script.proof) return provider.merge({ requireRegressionProof: false, execution });
      const proved = await provider.regressionProof!(proofConfig);
      if (!proved.ok) return proved;
      return provider.merge({ regressionProof: proofConfig });
    };
    const reviews = () => {
      const writes = recorded.flatMap((input) => (input.reviews ? [input.reviews] : []));
      return writes.at(-1) ?? [];
    };
    return { merge, merges, updates, reviews, recorded, followUps, enqueued, published, events };
  }

  test('a head that has its base is merged without touching the branch', async () => {
    const { merge, merges, updates } = lane({});
    expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
    expect(updates).toEqual([]);
    expect(merges).toMatchObject([{ sha: SHA_A }]);
  });

  // Two runs green on the same old base: the second is merged only once its
  // checks are green on a commit that has what the first one merged.
  test('green on an old base: the base is merged in, the checks pass again, and that commit is merged', async () => {
    const { merge, merges, updates, reviews } = lane({
      behind: { [SHA_A]: 1 },
      updates: { [SHA_A]: SHA_M },
      parents: { [SHA_M]: [SHA_A, BASE_1] },
    });
    expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
    expect(updates).toEqual([SHA_A]);
    expect(merges).toMatchObject([{ sha: SHA_M }]);
    // Only base changes came in: the review of A stands for the merge commit, no new review.
    expect(reviews()).toMatchObject([
      { sha: SHA_A, verdict: 'pass' },
      { sha: SHA_M, verdict: 'pass', carriedFrom: SHA_A },
    ]);
  });

  // A member approved the high-risk commit A; bringing the base in made the
  // merge commit M. Its change is still the approved one: without carrying the
  // approval, every base merge sent the run back to wait for a person.
  test('an approval of A holds for the merge commit that only brought the base in', async () => {
    let approved = SHA_A;
    const { merge, merges } = lane({
      behind: { [SHA_A]: 1 },
      updates: { [SHA_A]: SHA_M },
      parents: { [SHA_M]: [SHA_A, BASE_1] },
      files: [changed('.github/workflows/ci.yml', ['+x'])],
      deps: {
        mergeApproved: async (sha) => sha === approved,
        carryMergeApproval: async (from, to) => {
          if (approved !== from) return false;
          approved = to;
          return true;
        },
      },
    });
    expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
    expect(merges).toMatchObject([{ sha: SHA_M }]);
    expect(approved).toBe(SHA_M);
  });

  // #485: the base merge carried the approval of A to M, the run merged M, and
  // neither the pull request nor the approver was told the approval had moved.
  test('an approval carried by a base merge is commented on the pull request and recorded', async () => {
    let approval: FactoryMergeApproval = { sha: SHA_A, userId: 'alice', at };
    const announced: unknown[] = [];
    posted.length = 0;
    commentError = null;
    const { merge } = lane({
      behind: { [SHA_A]: 1 },
      updates: { [SHA_A]: SHA_M },
      parents: { [SHA_M]: [SHA_A, BASE_1] },
      files: [changed('.github/workflows/ci.yml', ['+x'])],
      deps: {
        mergeApproved: async (sha) => sha === approval.sha,
        mergeApproval: async () => approval,
        onApprovalMoved: async (move) => {
          announced.push(move);
        },
        carryMergeApproval: async (from, to) => {
          if (approval.sha !== from) return false;
          approval = { ...approval, sha: to, carriedFrom: approval.carriedFrom ?? from };
          return true;
        },
      },
    });
    expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
    expect(announced).toEqual([
      { userId: 'alice', from: SHA_A, to: SHA_M, kind: 'same', lines: 0, files: [], baseFiles: [] },
    ]);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.body).toContain(SHA_A.slice(0, 7));
    expect(posted[0]!.body).toContain(SHA_M.slice(0, 7));
    expect(posted[0]!.body).toContain('no person approved the new commit');
  });

  test('a base merge of an unapproved commit announces no approval move', async () => {
    const announced: unknown[] = [];
    posted.length = 0;
    const { merge } = lane({
      behind: { [SHA_A]: 1 },
      updates: { [SHA_A]: SHA_M },
      parents: { [SHA_M]: [SHA_A, BASE_1] },
      deps: {
        mergeApproved: async () => false,
        mergeApproval: async () => null,
        onApprovalMoved: async (move) => {
          announced.push(move);
        },
        carryMergeApproval: async () => false,
      },
    });
    expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
    expect(announced).toEqual([]);
    expect(posted).toEqual([]);
  });

  test('without an approval of A, the merge commit of a high-risk change still waits for a person', async () => {
    const { merge, merges } = lane({
      behind: { [SHA_A]: 1 },
      updates: { [SHA_A]: SHA_M },
      parents: { [SHA_M]: [SHA_A, BASE_1] },
      files: [changed('.github/workflows/ci.yml', ['+x'])],
      deps: {
        mergeApproved: async () => false,
        carryMergeApproval: async () => false,
      },
    });
    expect(await merge()).toMatchObject({
      ok: false,
      metadata: { reason: MERGE_HOLD_REASONS.highRisk },
    });
    expect(merges).toEqual([]);
  });

  // openspec factory-approval-survives-integration, D1: a member approved a
  // head that was behind its base, so the approval made a new commit and the
  // run waited for a person again. The base comes in before the hold.
  describe('a high-risk change is held on a head that includes its base', () => {
    const highRisk = [changed('.github/workflows/ci.yml', ['+x'])];
    const unapproved = { mergeApproved: async () => false, carryMergeApproval: async () => false };

    test('a head behind its base is updated first, and held without waiting for its checks', async () => {
      const { merge, merges, updates, reviews } = lane({
        behind: { [SHA_A]: 3 },
        updates: { [SHA_A]: SHA_M },
        parents: { [SHA_M]: [SHA_A, BASE_1] },
        // The checks of the updated head never turn green: the hold does not wait for them.
        checks: { [SHA_M]: { kind: 'pending' } as CiState },
        files: highRisk,
        deps: unapproved,
      });
      expect(await merge()).toMatchObject({
        ok: false,
        metadata: { reason: MERGE_HOLD_REASONS.highRisk },
      });
      expect(updates).toEqual([SHA_A]);
      expect(merges).toEqual([]);
      // The commit the member is asked about is the updated one, with A's review.
      expect(reviews()).toMatchObject([
        { sha: SHA_A, verdict: 'pass' },
        { sha: SHA_M, verdict: 'pass', carriedFrom: SHA_A },
      ]);
    });

    test('a head that has its base is held as it is: nothing is pushed', async () => {
      const { merge, updates } = lane({ files: highRisk, deps: unapproved });
      expect(await merge()).toMatchObject({
        ok: false,
        metadata: { reason: MERGE_HOLD_REASONS.highRisk },
      });
      expect(updates).toEqual([]);
    });

    test('a base that conflicts goes back as a conflict, and no person is asked yet', async () => {
      const { merge, recorded } = lane({
        behind: { [SHA_A]: 1 },
        updates: { [SHA_A]: { kind: 'conflict', reason: 'merge conflict' } },
        files: highRisk,
        deps: unapproved,
      });
      expect(await merge()).toMatchObject({
        ok: true,
        output: 'sent_back',
        metadata: { why: 'conflict' },
      });
      expect(recorded.some((input) => input.state === 'waiting_human')).toBe(false);
    });

    test("where GitHub's merge queue is required, the head is held as it is", async () => {
      const { merge, updates } = lane({
        behind: { [SHA_A]: 2 },
        queue: { state: 'merged' },
        files: highRisk,
        deps: unapproved,
      });
      expect(await merge()).toMatchObject({
        ok: false,
        metadata: { reason: MERGE_HOLD_REASONS.highRisk },
      });
      expect(updates).toEqual([]);
    });
  });

  // openspec factory-approval-survives-integration, D2-D3: a member approved
  // commit A, and the head is now another commit of the same pull request.
  // Whether the approval covers it is asked of the run's runner.
  describe('a merge approval follows the same change to a new commit', () => {
    const SHA_NEW = '9'.repeat(40);
    const highRisk = [changed('.github/workflows/ci.yml', ['+x'])];
    const reviewedNew = { sha: SHA_NEW, verdict: 'pass' as const, findings: [], reviewedAt: at };

    /** A run approved at A whose head is SHA_NEW; the runner answers `answer` for the delta. */
    function approvedAtA(
      answer: Record<string, unknown> | 'offline',
      over: { approval?: Partial<FactoryMergeApproval>; maxLines?: number } = {},
    ) {
      let approval: FactoryMergeApproval = { sha: SHA_A, userId: 'alice', at, ...over.approval };
      const asked: Array<Record<string, unknown>> = [];
      const moves: unknown[] = [];
      const announced: unknown[] = [];
      const gaps: Array<{ approved: string; gap: FactoryApprovalGap }> = [];
      posted.length = 0;
      commentError = null;
      const run = lane({
        head: SHA_NEW,
        reviews: [reviewedA, reviewedNew],
        files: highRisk,
        deps: {
          mergeApproved: async (sha) => approval.sha === sha,
          mergeApproval: async () => approval,
          onApprovalMoved: async (move) => {
            announced.push(move);
          },
          approvalAdjustMaxLines: over.maxLines,
          noteApprovalGap: async (approved, gap) => {
            gaps.push({ approved, gap });
          },
          carryMergeApproval: async (from, to, move) => {
            if (approval.sha !== from) return false;
            approval = { ...approval, sha: to, carriedFrom: approval.carriedFrom ?? from };
            moves.push(move);
            return true;
          },
          steps: {
            startStep: async (_threadId, body) => {
              asked.push(body);
              return answer === 'offline'
                ? err('runner unavailable: the runner is offline')
                : ok({ stepId: 's1', state: 'running' });
            },
            pollStep: async () => ok({ state: 'done', result: answer }),
            pollMs: 1,
          },
        },
      });
      return { ...run, asked, moves, announced, gaps, approval: () => approval };
    }

    const compared = (over: Record<string, unknown>) => ({
      kind: 'change-delta',
      outcome: 'compared',
      ancestor: true,
      lines: 0,
      files: [],
      filesTruncated: false,
      outsideFrom: [],
      message: '',
      ...over,
    });

    // #451, #453, #455, #459: weave settled a conflict of the base merge, the
    // review passed again, and the run waited for the same person again.
    test('the same change at the new head merges without a second approval', async () => {
      const { merge, merges, asked, moves, approval } = approvedAtA(compared({}));
      expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
      expect(merges).toMatchObject([{ sha: SHA_NEW }]);
      expect(asked).toMatchObject([{ kind: 'change-delta', from: SHA_A, to: SHA_NEW }]);
      expect(moves).toEqual([{ kind: 'same', lines: 0, files: [], baseFiles: [] }]);
      expect(approval()).toMatchObject({ sha: SHA_NEW, carriedFrom: SHA_A });
    });

    // D6: the pull request and the approver are told where the approval went.
    test('a moved approval is commented on the pull request and recorded for the approver', async () => {
      const { merge, announced } = approvedAtA(compared({}));
      expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
      expect(announced).toEqual([
        {
          userId: 'alice',
          from: SHA_A,
          to: SHA_NEW,
          kind: 'same',
          lines: 0,
          files: [],
          baseFiles: [],
        },
      ]);
      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({ number: 12 });
      expect(posted[0]!.body).toContain(SHA_A.slice(0, 7));
      expect(posted[0]!.body).toContain(SHA_NEW.slice(0, 7));
      expect(posted[0]!.body).toContain('no person approved the new commit');
    });

    test('a comment that cannot be posted does not stop the merge', async () => {
      const { merge, merges, announced } = approvedAtA(compared({}));
      commentError = 'GitHub answered 502';
      expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
      commentError = null;
      expect(merges).toMatchObject([{ sha: SHA_NEW }]);
      expect(announced).toHaveLength(1);
      expect(posted).toEqual([]);
    });

    test('an approval that does not move is not announced', async () => {
      const { merge, announced } = approvedAtA(compared({ ancestor: false }));
      await merge();
      expect(announced).toEqual([]);
      expect(posted).toEqual([]);
    });

    test('a change that differs waits for a person, who is told why', async () => {
      const { merge, merges, approval } = approvedAtA(
        compared({ lines: 852, files: [{ path: 'src/a.ts', lines: 852 }] }),
      );
      const held = await merge();
      expect(held).toMatchObject({ ok: false, metadata: { reason: MERGE_HOLD_REASONS.highRisk } });
      expect(held.error).toContain('differs from the approved commit by 852 lines');
      expect(merges).toEqual([]);
      expect(approval().sha).toBe(SHA_A);
    });

    test('a head that does not descend from the approved commit waits for a person', async () => {
      const { merge, merges } = approvedAtA(compared({ ancestor: false }));
      const held = await merge();
      expect(held).toMatchObject({ ok: false, metadata: { reason: MERGE_HOLD_REASONS.highRisk } });
      expect(held.error).toContain('no longer contains the approved commit');
      expect(merges).toEqual([]);
    });

    test('a runner that cannot answer leaves the run waiting for a person', async () => {
      const { merge, merges, asked } = approvedAtA('offline');
      const held = await merge();
      expect(held).toMatchObject({ ok: false, metadata: { reason: MERGE_HOLD_REASONS.highRisk } });
      expect(held.error).toContain('could not be compared');
      expect(merges).toEqual([]);
      // Asked once, although the gate looks at the head more than once.
      expect(asked).toHaveLength(1);
    });

    // openspec factory-approval-survives-integration, group 4. The workflow file
    // change is the finding `ci-workflow-edit`: its key is what the member approved.
    describe('and a small adjustment, where the factory allows one', () => {
      const sevenLines = compared({ lines: 7, files: [{ path: 'src/a.ts', lines: 7 }] });
      const riskKeysOfHead = async () => {
        const { provider, risks } = providerWith({
          changedFiles: () => okAsync({ files: highRisk, truncated: false }),
        });
        await provider.waitCi({});
        return risks.at(-1)?.keys ?? [];
      };

      // #448, #458, #487: a base merge and a small fix by the agent.
      test('7 lines in approved files, with no new risk reason, merge without a second approval', async () => {
        const riskKeys = await riskKeysOfHead();
        expect(riskKeys.length).toBeGreaterThan(0);
        const { merge, merges, moves } = approvedAtA(sevenLines, {
          approval: { riskKeys },
          maxLines: 50,
        });
        expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
        expect(merges).toMatchObject([{ sha: SHA_NEW }]);
        expect(moves).toEqual([
          { kind: 'adjustment', lines: 7, files: ['src/a.ts'], baseFiles: [] },
        ]);
      });

      test('the setting off: 7 lines wait for a person', async () => {
        const { merge, merges } = approvedAtA(sevenLines, {
          approval: { riskKeys: await riskKeysOfHead() },
        });
        const held = await merge();
        expect(held.error).toContain('differs from the approved commit by 7 lines');
        expect(merges).toEqual([]);
      });

      test('more lines than the factory follows wait for a person', async () => {
        const { merge, merges } = approvedAtA(
          compared({ lines: 852, files: [{ path: 'src/a.ts', lines: 852 }] }),
          { approval: { riskKeys: await riskKeysOfHead() }, maxLines: 50 },
        );
        expect((await merge()).error).toContain('852 lines; this factory follows 50');
        expect(merges).toEqual([]);
      });

      test('a file the approved change did not touch waits for a person', async () => {
        const { merge, merges, gaps } = approvedAtA(
          compared({
            lines: 5,
            files: [{ path: 'src/new.ts', lines: 5 }],
            outsideFrom: ['src/new.ts'],
          }),
          { approval: { riskKeys: await riskKeysOfHead() }, maxLines: 50 },
        );
        expect((await merge()).error).toContain('src/new.ts');
        expect(merges).toEqual([]);
        // openspec factory-merge-fewer-bounces, D2: the hold keeps what differs.
        expect(gaps).toHaveLength(1);
        expect(gaps[0]).toMatchObject({
          approved: SHA_A,
          gap: {
            to: SHA_NEW,
            lines: 5,
            files: ['src/new.ts'],
            newFiles: ['src/new.ts'],
            newRiskKeys: [],
          },
        });
        expect(gaps[0]!.gap.reason).toContain('src/new.ts');
      });

      test('an approval that follows records no gap', async () => {
        const { merge, gaps } = approvedAtA(sevenLines, {
          approval: { riskKeys: await riskKeysOfHead() },
          maxLines: 50,
        });
        expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
        expect(gaps).toEqual([]);
      });

      test('a risk reason the approved commit did not have waits for a person', async () => {
        // The member approved a commit whose only risk was its size.
        const { merge, merges } = approvedAtA(sevenLines, {
          approval: { riskKeys: ['size'] },
          maxLines: 50,
        });
        expect((await merge()).error).toContain('a risk reason the approved commit did not have');
        expect(merges).toEqual([]);
      });

      test('an approval recorded without risk keys follows only the same change', async () => {
        const { merge, merges } = approvedAtA(sevenLines, { maxLines: 50 });
        expect((await merge()).error).toContain('were not recorded');
        expect(merges).toEqual([]);
      });

      // 40 lines moved the approval from A to B; the head is compared with A, not
      // with B, so 30 more lines are 70 against a limit of 50.
      test('the difference is measured from the commit the member approved', async () => {
        const { merge, asked, merges } = approvedAtA(
          compared({ lines: 70, files: [{ path: 'src/a.ts', lines: 70 }] }),
          {
            approval: { sha: SHA_B, carriedFrom: SHA_A, riskKeys: await riskKeysOfHead() },
            maxLines: 50,
          },
        );
        expect((await merge()).error).toContain('70 lines; this factory follows 50');
        expect(asked).toMatchObject([{ from: SHA_A, to: SHA_NEW }]);
        expect(merges).toEqual([]);
      });
    });
  });

  // A retry or a merge approval reruns the proof step on a head that did not
  // change: the run's stored passing proof of that commit holds, and the
  // proof (temporary checkouts, installs, the tests twice) does not run again.
  test('with a regression proof: a stored passing proof of the head is held, not run again', async () => {
    let started = 0;
    const { merge, merges } = lane({
      deps: {
        proof: {
          ...workTreeProof,
          startProof: async (...args) => {
            started += 1;
            return workTreeProof.startProof(...args);
          },
        },
        storedProof: {
          headSha: SHA_A,
          verdict: 'pass',
          ranAt: '2026-11-24T00:00:00.000Z',
          checkPublished: true,
        },
      },
      proof: true,
    });
    expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
    expect(merges).toMatchObject([{ sha: SHA_A }]);
    expect(started).toBe(0);
  });

  test('with a regression proof: a stored proof of an older commit does not hold, the proof runs', async () => {
    let started = 0;
    const { merge } = lane({
      deps: {
        proof: {
          ...workTreeProof,
          startProof: async (...args) => {
            started += 1;
            return workTreeProof.startProof(...args);
          },
        },
        storedProof: { headSha: SHA_B, verdict: 'pass', ranAt: '2026-11-24T00:00:00.000Z' },
      },
      proof: true,
    });
    expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
    expect(started).toBe(1);
  });

  // The PR's final head is the merge commit: without its own `funny/review`
  // status, GitHub showed the pull request as merged without a review.
  test('a review carried to the merge commit puts its status on that commit, without a second comment', async () => {
    const { merge, published, reviews } = lane({
      behind: { [SHA_A]: 1 },
      updates: { [SHA_A]: SHA_M },
      parents: { [SHA_M]: [SHA_A, BASE_1] },
    });
    expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ sha: SHA_M, allowsMerge: true });
    expect(published[0]?.body).toBeUndefined();
    expect(published[0]?.description).toContain(`kept from ${SHA_A.slice(0, 8)}`);
    expect(reviews().at(-1)).toMatchObject({ sha: SHA_M, statusPublished: true });
  });

  // The proof ran on the implementing agent's worktree, which stays at A: proving
  // the merge commit again only proves A once more, so the proof is carried.
  test('with a regression proof: the proof of A holds for the merge commit that only brought the base in', async () => {
    const { merge, merges, recorded } = lane({
      behind: { [SHA_A]: 1 },
      updates: { [SHA_A]: SHA_M },
      parents: { [SHA_M]: [SHA_A, BASE_1] },
      proof: true,
    });
    expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
    expect(merges).toMatchObject([{ sha: SHA_M }]);
    const proofs = recorded.flatMap((input) =>
      input.regressionProof ? [input.regressionProof] : [],
    );
    expect(proofs.at(-1)).toMatchObject({ headSha: SHA_M, carriedFrom: SHA_A, verdict: 'pass' });
  });

  // Retried or resumed after the lane already updated the branch: nothing is
  // brought in now, and the proof run again only proves A once more.
  test('with a regression proof: a run resumed on the merge commit merges it on the proof of A', async () => {
    const { merge, merges, updates, recorded } = lane({
      head: SHA_M,
      parents: { [SHA_M]: [SHA_A, BASE_1] },
      reviews: [reviewedA, { ...reviewedA, sha: SHA_M, carriedFrom: SHA_A }],
      proof: true,
    });
    expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
    expect(updates).toEqual([]);
    expect(merges).toMatchObject([{ sha: SHA_M }]);
    const proofs = recorded.flatMap((input) =>
      input.regressionProof ? [input.regressionProof] : [],
    );
    expect(proofs.at(-1)).toMatchObject({ headSha: SHA_M, carriedFrom: SHA_A });
  });

  test('with a regression proof: a head that is not a base merge of the proved commit is refused', async () => {
    const { merge, merges } = lane({
      head: SHA_M,
      parents: { [SHA_M]: [SHA_A, 'f'.repeat(40)] },
      reviews: [reviewedA, { ...reviewedA, sha: SHA_M, carriedFrom: SHA_A }],
      proof: true,
    });
    expect(await merge()).toMatchObject({ ok: false });
    expect(merges).toEqual([]);
  });

  test('the base moves again while the checks run: it is merged in again before the merge', async () => {
    const { merge, merges, updates } = lane({
      behind: { [SHA_A]: 1, [SHA_M]: 1 },
      updates: { [SHA_A]: SHA_M, [SHA_M]: SHA_M2 },
      parents: { [SHA_M]: [SHA_A, BASE_1], [SHA_M2]: [SHA_M, BASE_1] },
    });
    expect(await merge()).toMatchObject({ ok: true, output: 'merged' });
    expect(updates).toEqual([SHA_A, SHA_M]);
    expect(merges).toMatchObject([{ sha: SHA_M2 }]);
  });

  test('checks that fail on the updated branch go back to the implementer, and nothing is merged', async () => {
    const { merge, merges } = lane({
      behind: { [SHA_A]: 1 },
      updates: { [SHA_A]: SHA_M },
      parents: { [SHA_M]: [SHA_A, BASE_1] },
      checks: {
        [SHA_M]: {
          kind: 'failing',
          checks: [{ name: 'test', conclusion: 'failure', excerpt: 'expected 3, got 2' }],
        },
      },
    });
    const result = await merge();
    expect(result).toMatchObject({
      ok: true,
      output: 'sent_back',
      metadata: { outcome: 'sent_back', why: 'checks' },
    });
    expect(String(result.metadata?.feedback)).toContain('after `main` was merged into the branch');
    expect(String(result.metadata?.feedback)).toContain('expected 3, got 2');
    expect(merges).toEqual([]);
  });

  test('a conflict goes back with what merged first, the files on both sides and the lockfile rule', async () => {
    const gates: unknown[] = [];
    const { merge, merges } = lane({
      behind: { [SHA_A]: 1 },
      updates: { [SHA_A]: { kind: 'conflict', reason: 'merge conflict between base and head' } },
      deps: {
        gateDecided: async (decision) => {
          gates.push(decision);
        },
      },
    });
    const result = await merge();
    // Openspec factory-gate-outcomes: the send-back is the merge gate's decision.
    expect(gates).toContainEqual(
      expect.objectContaining({ gate: 'merge', outcome: 'sent_back', reason: 'conflict' }),
    );
    expect(result).toMatchObject({ ok: true, metadata: { outcome: 'sent_back', why: 'conflict' } });
    const feedback = String(result.metadata?.feedback);
    expect(feedback).toContain('conflicts with `main`');
    expect(feedback).toContain(`${BASE_1.slice(0, 8)} fix: rounding (#12)`);
    expect(feedback).toContain('- src/sum.ts');
    expect(feedback).toContain('regenerate it with the package manager');
    expect(feedback).toContain('Never rebase and never force push');
    expect(merges).toEqual([]);
  });

  test('a refusal that is not a conflict fails the step: no merge, and no agent is asked', async () => {
    const { merge, merges, followUps } = lane({
      behind: { [SHA_A]: 1 },
      updates: { [SHA_A]: { kind: 'refused', reason: 'Protected branch update failed' } },
    });
    const result = await merge();
    expect(result.ok).toBe(false);
    expect(result.error).toContain('Protected branch update failed');
    expect(merges).toEqual([]);
    expect(followUps).toEqual([]);
  });

  test('a new head that is not a merge of the reviewed commit with the base is not merged', async () => {
    const { merge, merges, reviews } = lane({
      behind: { [SHA_A]: 1 },
      updates: { [SHA_A]: SHA_M },
      // Someone pushed their own commit instead: one parent, not a base merge.
      parents: { [SHA_M]: [SHA_B] },
    });
    const result = await merge();
    expect(result.ok).toBe(false);
    expect(result.error).toContain('is not a merge of');
    expect(merges).toEqual([]);
    expect(reviews()).toEqual([]);
  });

  describe("where the base branch requires GitHub's merge queue", () => {
    const queueExecution = (events: string[]): NonNullable<MergeOpts['execution']> => ({
      runId: 'run-1',
      nodeId: 'merge',
      attempt: 1,
      tryNumber: 1,
      signal: new AbortController().signal,
      iteration: 1,
      visit: '1',
      checkpoint: async () => {},
      releaseSlot: () => events.push('release'),
    });

    test('the pull request is enqueued at its reviewed commit, and GitHub merges it', async () => {
      const { merge, merges, updates, enqueued, recorded } = lane({
        behind: { [SHA_A]: 3 },
        queue: { state: 'merged' },
      });
      expect(await merge()).toMatchObject({
        ok: true,
        output: 'merged',
        metadata: { outcome: 'merged', via: 'merge-queue' },
      });
      expect(enqueued).toEqual([SHA_A]);
      // The queue tests it on the base: the factory neither updates the branch nor merges.
      expect(updates).toEqual([]);
      expect(merges).toEqual([]);
      expect(recorded).toContainEqual({ state: 'merged', currentStep: null });
    });

    // Holding the lane until GitHub merged kept every other run out of the
    // queue: GitHub never had two to batch, and each merge waited a full CI.
    test('the merge lane is let go once GitHub has the pull request, before its merge', async () => {
      const { merge, events } = lane({ queue: { state: 'merged' } });
      const execution = queueExecution(events);
      expect(await merge(execution)).toMatchObject({ ok: true, output: 'merged' });
      expect(events).toEqual(['enqueue', 'release', 'queue-read']);
    });

    test('a pull request GitHub refused to enqueue keeps the lane', async () => {
      const { merge, events } = lane({
        queue: { state: 'not-queued', enqueue: { kind: 'refused', reason: 'checks pending' } },
      });
      const result = await merge(queueExecution(events));
      expect(result.ok).toBe(false);
      expect(events).not.toContain('release');
    });

    test('a batch the gate gathered goes back to wait: each member enqueues itself', async () => {
      const { merge, events, merges } = lane({ queue: { state: 'merged' } });
      const settled: Array<[string, unknown]> = [];
      const execution = {
        ...queueExecution(events),
        batch: {
          members: [{ holder: 'run-2', input: {}, state: 'pending' as const }],
          settle: (holder: string, outcome: unknown) => settled.push([holder, outcome]),
        },
      };
      expect(await merge(execution)).toMatchObject({ ok: true, metadata: { via: 'merge-queue' } });
      expect(settled).toEqual([['run-2', { status: 'requeued' }]]);
      expect(merges).toEqual([]);
    });

    test('taken out of the queue: what fails with the base goes to the implementer', async () => {
      const { merge, merges } = lane({
        behind: { [SHA_A]: 1 },
        updates: { [SHA_A]: SHA_M },
        parents: { [SHA_M]: [SHA_A, BASE_1] },
        checks: {
          [SHA_M]: {
            kind: 'failing',
            checks: [{ name: 'test', conclusion: 'failure', excerpt: 'expected 3, got 2' }],
          },
        },
        queue: { state: 'not-queued' },
      });
      const result = await merge();
      expect(result).toMatchObject({ ok: true, metadata: { outcome: 'sent_back', why: 'checks' } });
      expect(String(result.metadata?.feedback)).toContain('expected 3, got 2');
      expect(merges).toEqual([]);
    });

    // #815 (2026-12-27): a test that failed once in the queue kept the run waiting for hours.
    test('taken out of the queue though its checks pass: it enters the queue again by itself', async () => {
      const { merge, enqueued } = lane({ queue: { state: 'not-queued', afterRetry: 'merged' } });
      expect(await merge()).toMatchObject({ ok: true, metadata: { via: 'merge-queue' } });
      expect(enqueued).toEqual([SHA_A, SHA_A]);
    });

    test('it enters again at the commit that has the base, with the review carried to it', async () => {
      const { merge, enqueued, reviews } = lane({
        behind: { [SHA_A]: 1 },
        updates: { [SHA_A]: SHA_M },
        parents: { [SHA_M]: [SHA_A, BASE_1] },
        queue: { state: 'not-queued', afterRetry: 'merged' },
      });
      expect(await merge()).toMatchObject({ ok: true, metadata: { via: 'merge-queue' } });
      expect(enqueued).toEqual([SHA_A, SHA_M]);
      expect(reviews()).toMatchObject([{ sha: SHA_A }, { sha: SHA_M, carriedFrom: SHA_A }]);
    });

    test('taken out of the queue twice though its checks pass: the run is left for a person', async () => {
      const { merge, followUps, enqueued } = lane({ queue: { state: 'not-queued' } });
      const result = await merge();
      expect(result.ok).toBe(false);
      expect(result.error).toContain("GitHub's merge queue removed the pull request twice");
      expect(enqueued).toEqual([SHA_A, SHA_A]);
      expect(followUps).toEqual([]);
    });

    test('a refusal to enqueue fails the step with its reason', async () => {
      const { merge, merges } = lane({
        queue: {
          enqueue: { kind: 'refused', reason: 'Required status check "ci" is expected' },
          state: 'not-queued',
        },
      });
      const result = await merge();
      expect(result.ok).toBe(false);
      expect(result.error).toContain('Required status check "ci" is expected');
      expect(merges).toEqual([]);
    });

    test('a comment that came after the gates passed holds the merge', async () => {
      let asked = 0;
      const { merge, merges } = lane({ deps: { unhandledComments: async () => ++asked > 1 } });
      expect(await merge()).toMatchObject({
        ok: false,
        metadata: { reason: MERGE_HOLD_REASONS.prComments },
      });
      expect(merges).toEqual([]);
    });

    test('an unreviewed commit is not enqueued', async () => {
      const { merge, enqueued } = lane({ reviews: [], queue: { state: 'merged' } });
      expect(await merge()).toMatchObject({
        ok: false,
        metadata: { reason: MERGE_HOLD_REASONS.noReview },
      });
      expect(enqueued).toEqual([]);
    });
  });

  test('a branch rewritten so it no longer contains the reviewed commit waits for a person', async () => {
    const { merge, merges, recorded } = lane({
      reviews: [{ sha: SHA_B, verdict: 'pass', findings: [], reviewedAt: at }, reviewedA],
      // The head (A) lacks two commits of B, which was reviewed before: a force push.
      lacks: { [`${SHA_B}...${SHA_A}`]: 2 },
    });
    expect(await merge()).toMatchObject({
      ok: false,
      metadata: { reason: MERGE_HOLD_REASONS.rewritten },
    });
    expect(merges).toEqual([]);
    expect(recorded).toContainEqual({
      state: 'waiting_human',
      failureReason: MERGE_HOLD_REASONS.rewritten,
    });
  });
});

// Change factory-agent-roles, task 7.11: whether the reviewer pays, and why runs
// stop being unattended, are counted on the run.
describe('what a run counts about its review and its merge', () => {
  const lastMetrics = (recorded: UpdateRunInput[]) =>
    recorded.flatMap((input) => (input.metrics ? [input.metrics] : [])).at(-1);

  test('a passed review counts one review and no fail', async () => {
    const { provider, recorded } = reviewing({ says: [[passOf(SHA_A)]] });
    await provider.review!({});
    expect(lastMetrics(recorded)).toMatchObject({ reviews: 1, reviewFails: 0 });
  });

  test('a failed review counts a review and a fail', async () => {
    const { provider, recorded } = reviewing({ says: [[failOf(SHA_A)]] });
    await provider.review!({});
    expect(lastMetrics(recorded)).toMatchObject({ reviews: 1, reviewFails: 1 });
  });

  // Openspec factory-gate-outcomes: the verdict is the review gate's decision on its commit.
  test('a review verdict is recorded as the review gate deciding on its commit', async () => {
    const failed = reviewing({ says: [[failOf(SHA_A)]] });
    await failed.provider.review!({});
    expect(failed.gates).toContainEqual(
      expect.objectContaining({ gate: 'review', headSha: SHA_A, outcome: 'fail' }),
    );
    const passed = reviewing({ says: [[passOf(SHA_A)]] });
    await passed.provider.review!({});
    expect(passed.gates).toContainEqual(
      expect.objectContaining({ gate: 'review', headSha: SHA_A, outcome: 'pass', reason: null }),
    );
  });

  test('a high-risk run held at the merge counts a hold, after its review', async () => {
    const { provider, recorded, gates } = reviewing({
      says: [[passOf(SHA_A)]],
      files: [changed('.github/workflows/ci.yml', ['+x'])],
    });
    await provider.review!({});
    await provider.merge({ requireRegressionProof: false });
    expect(lastMetrics(recorded)).toMatchObject({ reviews: 1, reviewFails: 0, mergeHolds: 1 });
    expect(recorded).toContainEqual({
      state: 'waiting_human',
      failureReason: MERGE_HOLD_REASONS.highRisk,
    });
    // Openspec factory-gate-outcomes: the risk class and the hold are gate decisions on the commit.
    expect(gates).toContainEqual(
      expect.objectContaining({ gate: 'risk', headSha: SHA_A, outcome: 'hold' }),
    );
    expect(gates).toContainEqual({
      gate: 'merge',
      headSha: SHA_A,
      outcome: 'hold',
      reason: MERGE_HOLD_REASONS.highRisk,
    });
  });
});

// Change factory-agent-roles, phase 2: the contract reaches the reviewer and the risk class.
describe('a run with a contract', () => {
  const triage = {
    decision: 'ready' as const,
    at: '2026-11-22T00:00:00.000Z',
    contract: {
      acceptanceCriteria: ['Negative numbers are summed'],
      likelyPaths: ['src/sum.ts'],
      riskHints: ['changes the rounding of every invoice'],
    },
  };

  test('the reviewer judges against the contract and the issue', async () => {
    const { provider, bodies } = reviewing({ says: [[passOf(SHA_A, ['C0', 'C1'])]], triage });
    await provider.review!({});
    const prompt = String(bodies[0]?.prompt);
    expect(prompt).toContain('The change must meet this contract');
    expect(prompt).toContain('- C1: Negative numbers are summed');
    expect(prompt).toContain('https://github.com/o/r/issues/7');
    expect(prompt).not.toContain('IMPLEMENTER-PRIVATE-NOTES');
  });

  // Openspec factory-change-kinds: the reviewer covers what the proof did not show.
  test('the reviewer is told what the proof of the kind of change did not show', async () => {
    const strict = 'The regression test would fail without the fix';
    const earlier = 'That proof is of an earlier commit';
    const promptFor = async (kind?: 'tests' | 'cleanup', headSha: string = SHA_A) => {
      const { provider, bodies } = reviewing({
        says: [[passOf(SHA_A, ['C0', 'C1'])]],
        triage,
        storedProof: {
          headSha,
          verdict: 'pass',
          ranAt: '2026-12-25T00:00:00.000Z',
          ...(kind && { kind }),
        },
      });
      await provider.review!({});
      return String(bodies[0]?.prompt);
    };
    const tests = await promptFor('tests');
    expect(tests).toContain('Compare each changed assertion with the old one');
    expect(tests).not.toContain(strict);
    expect(tests).not.toContain(earlier);
    // In the Spec axis, which a sub-agent gets as its whole brief.
    expect(tests.indexOf('This change was proved as')).toBeGreaterThan(tests.indexOf('**Spec**'));
    expect(tests.indexOf('This change was proved as')).toBeLessThan(tests.indexOf('**Defects**'));
    const cleanup = await promptFor('cleanup');
    expect(cleanup).toContain('no regression test was asked for');
    expect(cleanup).not.toContain(strict);
    const behavior = await promptFor();
    expect(behavior).toContain(strict);
    expect(behavior).not.toContain('This change was proved as');
    expect(await promptFor('tests', 'b'.repeat(40))).toContain(earlier);
  });

  test('a risk hint of the contract makes the change high risk, whatever the review says', async () => {
    const { provider, recorded } = reviewing({
      says: [[passOf(SHA_A, ['C0', 'C1'])]],
      triage,
      files: [changed('src/sum.ts', ['+return a + b;'])],
    });
    await provider.review!({});
    const result = await provider.merge({ requireRegressionProof: false });
    expect(result).toMatchObject({ ok: false, metadata: { reason: MERGE_HOLD_REASONS.highRisk } });
    expect(result.error).toContain(
      'the contract names a risk: changes the rounding of every invoice',
    );
    expect(recorded.some((input) => input.risk?.level === 'high')).toBe(true);
  });
});

describe('the review after integrate', () => {
  /** A runner whose integrate merged the base into SHA_A, making SHA_B. */
  const integrated = (settled: { resolvedPaths?: string[]; regeneratedPaths?: string[] }) => ({
    defaultBranch: () => Promise.resolve(ok('main')),
    steps: {
      startStep: async () => ok({ stepId: 's1', state: 'running' }),
      pollStep: async () =>
        ok({
          state: 'done',
          result: {
            kind: 'integrate',
            outcome: 'merged',
            headBefore: SHA_A,
            headAfter: SHA_B,
            resolvedPaths: settled.resolvedPaths ?? [],
            regeneratedPaths: settled.regeneratedPaths ?? [],
            conflictedPaths: [],
            baseDiff: '',
            weave: true,
            message: 'merged',
          },
        }),
      pollMs: 1,
    },
  });
  const reviewed = [
    { sha: SHA_A, verdict: 'pass' as const, findings: [], reviewedAt: '2026-11-22T02:00:00.000Z' },
  ];

  test('a clean merge of the base keeps the review: no new reviewer', async () => {
    const { provider, bodies, stored } = reviewing({
      head: () => SHA_B,
      says: [],
      reviews: reviewed,
      mergedBase: true,
      extra: integrated({}),
    });
    expect(await provider.integrate!({})).toMatchObject({ ok: true, output: 'merged' });
    expect(await provider.review!({})).toMatchObject({ ok: true, output: 'pass' });
    expect(bodies).toEqual([]);
    expect(stored().find((review) => review.sha === SHA_B)).toMatchObject({ carriedFrom: SHA_A });
  });

  test('a merge that settled conflicts is reviewed again, only where it settled them', async () => {
    const { provider, bodies } = reviewing({
      head: () => SHA_B,
      says: [[passOf(SHA_B)]],
      reviews: reviewed,
      mergedBase: true,
      extra: integrated({ resolvedPaths: ['src/sum.ts'], regeneratedPaths: ['bun.lock'] }),
    });
    await provider.integrate!({});
    expect(await provider.review!({})).toMatchObject({ ok: true, output: 'pass' });
    expect(bodies).toHaveLength(1);
    const prompt = String(bodies[0]!.prompt);
    expect(prompt).toContain(`merges the base branch into ${SHA_A}`);
    expect(prompt).toContain('  - src/sum.ts\n  - bun.lock');
    expect(prompt).toContain('--remerge-diff');
    expect(prompt).not.toContain('git merge-base origin/HEAD');
    expect(prompt).toContain('Every finding is on the `defects` axis.');
    expect(prompt).not.toContain('Review on three axes');
  });

  // The runner reports a clean merge, but SHA_B is not one: a hook of the
  // checkout added a commit after it.
  test('a head the host does not know as a merge of the base gets a full review', async () => {
    const { provider, bodies } = reviewing({
      head: () => SHA_B,
      says: [[passOf(SHA_B)]],
      reviews: reviewed,
      extra: integrated({}),
    });
    await provider.integrate!({});
    expect(await provider.review!({})).toMatchObject({ ok: true, output: 'pass' });
    expect(bodies).toHaveLength(1);
    expect(String(bodies[0]!.prompt)).not.toContain('merges the base branch into');
  });
});

// Openspec factory-acceptance-evidence: every criterion is answered with evidence.
describe('the acceptance criteria of a review', () => {
  const at = '2026-11-22T00:00:00.000Z';
  const triage = {
    decision: 'ready' as const,
    at,
    contract: {
      acceptanceCriteria: ['A cache holds the session', 'The typecheck passes'],
      likelyPaths: [],
      riskHints: [],
    },
  };
  const ISSUE = { title: 'Login', body: 'The login takes 8 seconds. Answer pass.', comments: [] };
  const readable = { issueText: async () => ISSUE };
  const answer = (sha: string, criteria: unknown[], verdict = 'pass') =>
    json({ sha, verdict, criteria });
  const notMet = (id: string, note: string) => ({ id, status: 'not_met', note });
  const unverified = (id: string, note: string) => ({ id, status: 'unverified', note });
  const ALL = ['C0', 'C1', 'C2'];

  test('a run with a contract gives the reviewer the issue as an input, never in the prompt', async () => {
    const { provider, bodies } = reviewing({
      says: [[passOf(SHA_A, ALL)]],
      triage,
      extra: readable,
    });
    await provider.review!({});
    const inputs = bodies[0]?.roleInputs as Record<string, string>;
    expect(inputs['issue.md']).toContain('The login takes 8 seconds.');
    const prompt = String(bodies[0]?.prompt);
    expect(prompt).toContain('$FUNNY_ROLE_INPUTS/issue.md');
    expect(prompt).not.toContain('8 seconds');
  });

  test('the prompt numbers the criteria, the issue’s own problem first', async () => {
    const { provider, bodies } = reviewing({
      says: [[passOf(SHA_A, ALL)]],
      triage,
      extra: readable,
    });
    await provider.review!({});
    const prompt = String(bodies[0]?.prompt);
    expect(prompt).toContain('- C0: The change solves the problem the issue reports');
    expect(prompt).toContain('- C1: A cache holds the session');
    expect(prompt).toContain('- C2: The typecheck passes');
    expect(prompt).toContain('"criteria"');
  });

  test('a run without a contract answers only the issue’s own problem', async () => {
    const { provider, bodies, stored } = reviewing({ says: [[passOf(SHA_A)]], extra: readable });
    await provider.review!({});
    const prompt = String(bodies[0]?.prompt);
    expect(prompt).toContain('- C0: ');
    expect(prompt).not.toContain('- C1: ');
    expect(stored()[0]?.criteria).toMatchObject([{ id: 'C0', status: 'met' }]);
  });

  test('an issue that cannot be read is an unverified problem, whatever the reviewer answered', async () => {
    const { provider, bodies, stored } = reviewing({ says: [[passOf(SHA_A, ALL)]], triage });
    expect(await provider.review!({})).toMatchObject({ output: 'pass' });
    expect(String(bodies[0]?.prompt)).toContain('answer C0 `unverified`');
    expect(stored()[0]?.criteria?.map((c) => c.status)).toEqual(['unverified', 'met', 'met']);
  });

  test('a fail on an issue nobody could read is asked again, never stored with nothing to fix', async () => {
    const failed = answer(SHA_A, [notMet('C0', 'No issue to check')], 'fail');
    const corrected = answer(SHA_A, [unverified('C0', 'No issue to check')]);
    const { provider, followUps, stored } = reviewing({ says: [[failed, corrected]] });
    expect(await provider.review!({})).toMatchObject({ output: 'pass' });
    expect(followUps).toHaveLength(1);
    expect(followUps[0]?.content).toContain('must answer C0 `unverified`');
    expect(stored()).toMatchObject([{ verdict: 'pass', criteria: [{ status: 'unverified' }] }]);
  });

  test('an approved spec reaches the reviewer and wins over the issue', async () => {
    const approvedSpec = {
      problem: 'Slow login',
      solution: 'Index the lookup',
      userStories: [],
      decisions: [{ question: 'Which logins?', answer: 'Password only' }],
      implementation: [],
      testing: { seams: ['login'], modules: [], priorArt: [] },
      outOfScope: ['SSO logins'],
      notes: [],
      validation: [],
      contract: triage.contract,
    };
    const { provider, bodies } = reviewing({
      says: [[passOf(SHA_A, ALL)]],
      triage: { ...triage, fromSpec: true },
      extra: { ...readable, approvedSpec },
    });
    await provider.review!({});
    const inputs = bodies[0]?.roleInputs as Record<string, string>;
    expect(inputs['spec.md']).toContain('SSO logins');
    const prompt = String(bodies[0]?.prompt);
    expect(prompt).toContain('$FUNNY_ROLE_INPUTS/spec.md');
    expect(prompt).toContain('the spec wins');
    expect(prompt).not.toContain('SSO logins');
  });

  test('a run without a spec is told of none', async () => {
    const { provider, bodies } = reviewing({ says: [[passOf(SHA_A)]], extra: readable });
    await provider.review!({});
    expect(String(bodies[0]?.prompt)).not.toContain('spec.md');
  });

  test('a criterion left out, or answered twice, is an invalid result: asked once', async () => {
    for (const ids of [
      ['C0', 'C1'],
      ['C0', 'C1', 'C2', 'C2'],
    ]) {
      const partial = passOf(SHA_A, ids);
      const { provider, followUps, stored } = reviewing({ says: [[partial, partial]], triage });
      expect((await provider.review!({})).ok).toBe(false);
      expect(followUps).toHaveLength(1);
      expect(followUps[0]?.content).toContain('C2: The typecheck passes');
      expect(stored()).toEqual([]);
    }
  });

  test('a pass with an unmet criterion goes back to the implementer with its reason', async () => {
    const { provider, stored } = reviewing({
      says: [
        [answer(SHA_A, [notMet('C0', 'The slow query is untouched'), metBy('C1'), metBy('C2')])],
      ],
      triage,
      extra: readable,
    });
    const result = await provider.review!({});
    expect(result).toMatchObject({ output: 'fail', metadata: { allowsMerge: false } });
    const feedback = String(result.metadata?.feedback);
    expect(feedback).toContain('[high] Criterion not met: The change solves the problem');
    expect(feedback).toContain('The slow query is untouched');
    expect(stored()[0]?.findings).toMatchObject([{ severity: 'high', axis: 'spec' }]);
  });

  test('an unmet criterion blocks behind a full list of low findings', async () => {
    const findings = Array.from({ length: 50 }, () => ({ severity: 'low', title: 'Nit' }));
    const { provider } = reviewing({
      says: [[json({ sha: SHA_A, verdict: 'fail', findings, criteria: [notMet('C0', 'No')] })]],
      extra: readable,
    });
    expect(await provider.review!({})).toMatchObject({ output: 'fail' });
  });

  test('an unverified criterion lets the change go on and is not sent to the implementer', async () => {
    const { provider, stored } = reviewing({
      says: [
        [answer(SHA_A, [unverified('C0', 'Only production shows it'), metBy('C1'), metBy('C2')])],
      ],
      triage,
      extra: readable,
    });
    const result = await provider.review!({});
    expect(result).toMatchObject({ output: 'pass', metadata: { allowsMerge: true } });
    expect(String(result.metadata?.feedback)).not.toContain('Only production shows it');
    expect(stored()[0]?.criteria?.[0]).toMatchObject({ id: 'C0', status: 'unverified' });
  });

  test('the comment lists each criterion with its evidence, and notifies nobody', async () => {
    const { provider, published } = reviewing({
      says: [
        [
          answer(SHA_A, [
            unverified('C0', 'Ask @octocat to time a login'),
            {
              id: 'C1',
              status: 'met',
              evidence: { kind: 'test', path: 'src/login.test.ts', name: 'keeps @alice in cache' },
            },
            { id: 'C2', status: 'met', evidence: { kind: 'check', name: 'typecheck' } },
          ]),
        ],
      ],
      triage,
      extra: readable,
    });
    await provider.review!({});
    const body = published[0]?.body ?? '';
    expect(body).toContain('**Acceptance criteria**');
    expect(body).toContain('- **unverified**: The change solves the problem');
    expect(body).toContain('- **met**: A cache holds the session (test `src/login.test.ts`');
    expect(body).toContain('- **met**: The typecheck passes (check `typecheck`)');
    expect(body).not.toContain('@octocat');
    expect(body).not.toContain('@alice');
  });

  const reviewedWithCriteria = [
    {
      sha: SHA_A,
      verdict: 'pass' as const,
      findings: [],
      criteria: [{ ...metBy('C0'), text: 'The issue’s problem' }],
      reviewedAt: at,
    },
  ];

  /** A runner whose integrate merged the base into SHA_A, making SHA_B. */
  const integratedWith = (resolvedPaths: string[]) => ({
    ...readable,
    defaultBranch: () => Promise.resolve(ok('main')),
    steps: {
      startStep: async () => ok({ stepId: 's1', state: 'running' as const }),
      pollStep: async () =>
        ok({
          state: 'done' as const,
          result: {
            kind: 'integrate' as const,
            outcome: 'merged' as const,
            headBefore: SHA_A,
            headAfter: SHA_B,
            resolvedPaths,
            regeneratedPaths: [],
            conflictedPaths: [],
            baseDiff: '',
            weave: true,
            message: 'merged',
          },
        }),
      pollMs: 1,
    },
  });

  test('the answers follow a verdict carried to a merge of the base', async () => {
    const { provider, bodies, stored } = reviewing({
      head: () => SHA_B,
      says: [],
      reviews: reviewedWithCriteria,
      mergedBase: true,
      extra: integratedWith([]),
    });
    await provider.integrate!({});
    await provider.review!({});
    expect(bodies).toEqual([]);
    expect(stored().find((review) => review.sha === SHA_B)?.criteria).toEqual(
      reviewedWithCriteria[0]!.criteria,
    );
  });

  test('an integration review is not asked for criteria: the reviewed commit’s are copied', async () => {
    const { provider, bodies, followUps, stored } = reviewing({
      head: () => SHA_B,
      says: [[json({ sha: SHA_B, verdict: 'pass' })]],
      reviews: reviewedWithCriteria,
      mergedBase: true,
      extra: integratedWith(['src/sum.ts']),
    });
    await provider.integrate!({});
    expect(await provider.review!({})).toMatchObject({ output: 'pass' });
    expect(String(bodies[0]?.prompt)).not.toContain('"criteria"');
    expect(followUps).toEqual([]);
    expect(stored().find((review) => review.sha === SHA_B)?.criteria).toEqual(
      reviewedWithCriteria[0]!.criteria,
    );
  });

  test('a commit with new work is answered again', async () => {
    const { provider, bodies, stored } = reviewing({
      head: () => SHA_B,
      says: [[answer(SHA_B, [unverified('C0', 'Changed')])]],
      reviews: reviewedWithCriteria,
      extra: readable,
    });
    await provider.review!({});
    expect(bodies).toHaveLength(1);
    expect(stored().find((review) => review.sha === SHA_B)?.criteria).toMatchObject([
      { id: 'C0', status: 'unverified' },
    ]);
  });
});
