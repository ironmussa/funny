import { describe, expect, test } from 'bun:test';

import type {
  FactoryQueueLane,
  FactoryReviewVerdict,
  FactoryRun,
  FactoryRunState,
  FactoryStepOptionsRecord,
} from '@funny/shared/contracts/factory';
import i18next from 'i18next';

import {
  type FactoryBoardColumnId,
  factoryBoardColumn,
  factoryRunReplacements,
  factoryLaneDeliveryCards,
  layoutFactoryBoard,
} from '@/components/factory-board/board-columns';
import {
  factoryRunGateChips,
  factoryRunProblem,
  factoryRunStopInfo,
  isFactoryRunHeldForRisk,
} from '@/components/factory-board/run-gates';
import { factoryRunStrip } from '@/components/factory-board/run-progress';
import {
  factoryBoardStateChip,
  factoryRunStateChip,
} from '@/components/factory-board/run-state-chip';
import { factoryRunWaitingText } from '@/components/factory-board/run-waiting';
import { canCloseReplacedPr } from '@/components/thread/FactoryRunControls';
import { buildFactoryRun, buildFactorySpec } from '@/data/factory/testing';
import {
  factoryRunFallbackTitle,
  factoryRunTitle,
  filterFactoryRuns,
} from '@/lib/factory-run-labels';

/** An i18next with no resources: every text is its fallback, with its values filled in. */
const i18n = i18next.createInstance();
void i18n.init({ lng: 'en', resources: {}, initAsync: false });
const t = i18n.t.bind(i18n);

const NOW = Date.parse('2026-11-23T12:00:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW - hours * 3600_000).toISOString();

describe('factoryBoardColumn', () => {
  const expected: Record<FactoryRunState, FactoryBoardColumnId> = {
    requested: 'queue',
    queued: 'queue',
    triaging: 'triage',
    preparing: 'implementing',
    working: 'implementing',
    fixing: 'implementing',
    pr_open: 'pr',
    waiting_ci: 'pr',
    reviewing: 'review',
    merging: 'merge',
    needs_info: 'needs_person',
    needs_spec: 'needs_person',
    waiting_human: 'needs_person',
    failed: 'needs_person',
    no_change: 'needs_person',
    merged: 'done',
    done: 'done',
    stopped: 'done',
    on_hold: 'on_hold',
  };
  test('places every run state in one column', () => {
    for (const [state, column] of Object.entries(expected)) {
      expect(factoryBoardColumn(state)).toBe(column);
    }
  });
  test('a state this client does not know goes to a person', () => {
    expect(factoryBoardColumn('shiny_new_state')).toBe('needs_person');
  });
});

// openspec factory-delivery: Done means the code reached its destination branch.
describe('Delivery', () => {
  const lane = (name: string, delivery: FactoryQueueLane['delivery']) => ({
    projectId: 'p1',
    name,
    delivery,
  });
  const laneRun = (id: string, laneName: string, over: Partial<FactoryRun> = {}) => ({
    ...buildFactoryRun({ id, state: 'merged', lane: laneName, completedAt: hoursAgo(1), ...over }),
    projectId: 'p1',
  });

  test('a run the server marks as in delivery is Delivery, not Needs a person', () => {
    const columns = layoutFactoryBoard([
      buildFactoryRun({ id: 'ready', state: 'waiting_human', prUrl: 'u', delivery: true }),
      buildFactoryRun({ id: 'held', state: 'waiting_human', failureReason: 'high risk' }),
    ]);
    expect(columns.delivery.map((run) => run.id)).toEqual(['ready']);
    expect(columns.needs_person.map((run) => run.id)).toEqual(['held']);
  });

  test('the merged runs of a lane in delivery are on its card, in no column', () => {
    const runs = Array.from({ length: 11 }, (_, i) => laneRun(`r${i}`, 'posthog'));
    const lanes = [lane('posthog', 'changes_requested')];
    const columns = layoutFactoryBoard(runs, lanes);
    expect(columns.done).toEqual([]);
    expect(columns.delivery).toEqual([]);
    const cards = factoryLaneDeliveryCards(runs, lanes);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.lane.name).toBe('posthog');
    expect(cards[0]!.runs).toHaveLength(11);
  });

  test('a finished lane delivered its runs: they are Done', () => {
    const runs = [laneRun('r1', 'posthog')];
    const lanes = [lane('posthog', null)];
    expect(layoutFactoryBoard(runs, lanes).done.map((run) => run.id)).toEqual(['r1']);
    expect(factoryLaneDeliveryCards(runs, lanes)).toEqual([]);
  });

  test('a run whose lane is not listed is Done, never hidden', () => {
    const runs = [laneRun('r1', 'gone')];
    expect(layoutFactoryBoard(runs, [lane('posthog', 'open')]).done.map((r) => r.id)).toEqual([
      'r1',
    ]);
  });

  test('a lane run still working stays in its stage column', () => {
    const runs = [laneRun('w', 'posthog', { state: 'working', completedAt: null })];
    expect(layoutFactoryBoard(runs, [lane('posthog', 'collecting')]).implementing).toHaveLength(1);
  });

  test('a lane of another project with the same name holds no run', () => {
    const runs = [{ ...laneRun('r1', 'posthog'), projectId: 'p2' }];
    expect(layoutFactoryBoard(runs, [lane('posthog', 'open')]).done).toHaveLength(1);
  });
});

describe('layoutFactoryBoard', () => {
  test('keeps every finished run in Done, newest first', () => {
    const recent = buildFactoryRun({ id: 'recent', state: 'merged', completedAt: hoursAgo(2) });
    const old = buildFactoryRun({ id: 'old', state: 'merged', completedAt: hoursAgo(72) });
    const columns = layoutFactoryBoard([old, recent]);
    expect(columns.done.map((run) => run.id)).toEqual(['recent', 'old']);
  });

  test('orders the queue by its order, admitted runs first; other columns newest first', () => {
    const run = (id: string, overrides: Partial<FactoryRun>) =>
      buildFactoryRun({ id, completedAt: null, ...overrides });
    const columns = layoutFactoryBoard([
      run('second', { state: 'requested', queueOrder: 2, startedAt: hoursAgo(1) }),
      run('first', { state: 'requested', queueOrder: 1, startedAt: hoursAgo(5) }),
      run('admitted', { state: 'queued', admittedAt: hoursAgo(9) }),
      run('older', { state: 'working', admittedAt: hoursAgo(4) }),
      run('newer', { state: 'fixing', admittedAt: hoursAgo(1) }),
    ]);
    expect(columns.queue.map((r) => r.id)).toEqual(['admitted', 'first', 'second']);
    expect(columns.implementing.map((r) => r.id)).toEqual(['newer', 'older']);
  });

  // Issue #434: its run failed the regression proof, was stopped, and showed in
  // Done although nothing had fixed it.
  test('a run stopped after a failure waits for a person; a plain stop is done', () => {
    const columns = layoutFactoryBoard([
      buildFactoryRun({
        id: 'failed-then-stopped',
        issueNumber: 434,
        state: 'stopped',
        failureReason: 'regression_proof[regression-proof] failed',
        completedAt: hoursAgo(1),
      }),
      buildFactoryRun({
        id: 'stopped',
        issueNumber: 435,
        state: 'stopped',
        failureReason: null,
        completedAt: hoursAgo(1),
      }),
    ]);
    expect(columns.needs_person.map((run) => run.id)).toEqual(['failed-then-stopped']);
    expect(columns.done.map((run) => run.id)).toEqual(['stopped']);
  });

  // A split (or tracked) issue's run ended `done` and holds none of its parts
  // back: it is in Done at once, its parts are runs of their own.
  test('a run that handed its work to other issues is in Done, its parts on their own', () => {
    const triage = { decision: 'too_big' as const, at: hoursAgo(3), items: [] };
    const parent = buildFactoryRun({
      id: 'parent',
      issueNumber: 464,
      state: 'done',
      triage: { ...triage, existing: [542, 544] },
      completedAt: hoursAgo(2),
    });
    const split = buildFactoryRun({
      id: 'split',
      issueNumber: 470,
      state: 'done',
      triage: { ...triage, items: ['a'], splitInto: [471] },
      completedAt: hoursAgo(2),
    });
    const part = (id: string, issueNumber: number, state: FactoryRun['state']) =>
      buildFactoryRun({ id, issueNumber, state, completedAt: hoursAgo(1) });

    const board = layoutFactoryBoard([
      parent,
      split,
      part('p542', 542, 'merged'),
      part('p544', 544, 'waiting_human'),
    ]);
    expect(board.done.map((run) => run.id)).toEqual(expect.arrayContaining(['parent', 'split']));
    expect(board.needs_person.map((run) => run.id)).toEqual(['p544']);

    // Closed by the factory once its parts closed, even ones not on the board.
    const closed = layoutFactoryBoard([
      { ...parent, triage: { ...parent.triage!, partsClosedAt: hoursAgo(0) } },
    ]);
    expect(closed.done.map((run) => run.id)).toEqual(['parent']);
  });

  test('an ended run a newer run of its issue replaced is done', () => {
    const columns = layoutFactoryBoard([
      buildFactoryRun({
        id: 'first',
        issueNumber: 434,
        state: 'stopped',
        failureReason: 'regression_proof[regression-proof] failed',
        startedAt: hoursAgo(8),
        completedAt: hoursAgo(7),
      }),
      buildFactoryRun({
        id: 'earlier-failure',
        issueNumber: 434,
        state: 'failed',
        failureReason: 'ci failed',
        startedAt: hoursAgo(10),
        completedAt: hoursAgo(9),
      }),
      buildFactoryRun({
        id: 'resent',
        issueNumber: 434,
        state: 'working',
        startedAt: hoursAgo(6),
        completedAt: null,
      }),
    ]);
    expect(columns.needs_person).toEqual([]);
    expect(columns.done.map((run) => run.id)).toEqual(['first', 'earlier-failure']);
    expect(columns.implementing.map((run) => run.id)).toEqual(['resent']);
  });
});

describe('factoryRunReplacements', () => {
  const pr = (n: number) => `https://github.com/o/r/pull/${n}`;
  const old = buildFactoryRun({
    id: 'old',
    issueNumber: 463,
    state: 'failed',
    prUrl: pr(513),
    startedAt: hoursAgo(3),
  });
  const resent = buildFactoryRun({
    id: 'resent',
    issueNumber: 463,
    state: 'waiting_human',
    prUrl: pr(514),
    startedAt: hoursAgo(2),
  });

  test('maps each replaced run to the newest run of its issue', () => {
    const middle = buildFactoryRun({ id: 'middle', issueNumber: 463, startedAt: hoursAgo(2.5) });
    const other = buildFactoryRun({ id: 'other', issueNumber: 7, startedAt: hoursAgo(5) });
    const replaced = factoryRunReplacements([old, middle, resent, other]);
    expect(replaced.get('old')?.id).toBe('resent');
    expect(replaced.get('middle')?.id).toBe('resent');
    expect(replaced.has('resent')).toBe(false);
    expect(replaced.has('other')).toBe(false);
  });

  test('a run of the same issue in another factory replaces nothing', () => {
    const elsewhere = { ...resent, factoryId: 'another-factory' };
    expect(factoryRunReplacements([old, elsewhere]).size).toBe(0);
  });

  // A failed run a re-send replaced sits in Done with its PR still open: the
  // card offers to close it (the PR #513 left open by run 98a4408a).
  // Whether it was replaced is the server's (`offeredFactoryRunControls`, shared tests);
  // whether the PR is still open is GitHub's.
  test('the replaced run offers to close its own open PR', () => {
    const replaced = { controls: ['mark-done' as const, 'close-replaced-pr' as const] };
    expect(canCloseReplacedPr(replaced, 'OPEN')).toBe(true);
    expect(canCloseReplacedPr(replaced, 'CLOSED')).toBe(false);
    expect(canCloseReplacedPr({ controls: ['mark-done'] }, 'OPEN')).toBe(false);
  });
});

const review = (sha: string, verdict: 'pass' | 'fail'): FactoryReviewVerdict => ({
  sha,
  verdict,
  findings: verdict === 'fail' ? [{ severity: 'high', title: 'bug' }] : [],
  reviewedAt: hoursAgo(1),
});

const options = (stepId: string, model: string): FactoryStepOptionsRecord => ({
  stepId,
  threadId: `th-${model}`,
  provider: 'claude',
  model,
  effort: null,
  permissionMode: 'autoEdit',
  allowedTools: null,
  disallowedTools: null,
  thread: 'continue',
});

describe('factoryRunStrip', () => {
  const flowSteps = ['triage', 'implement', 'review', 'merge'];

  test('a second review round in progress', () => {
    const strip = factoryRunStrip(
      buildFactoryRun({
        state: 'reviewing',
        currentStep: 'review',
        flowSteps,
        reviews: [review('aaa', 'fail')],
      }),
    );
    expect(strip.map((s) => s.status)).toEqual(['done', 'done', 'current', 'pending']);
    expect(strip[2]?.round).toBe(2);
    expect(strip[1]?.round).toBeUndefined();
  });

  test('failed at the review step', () => {
    const strip = factoryRunStrip(
      buildFactoryRun({
        state: 'failed',
        currentStep: 'review',
        flowSteps,
        failureReason: 'boom',
        reviews: [review('aaa', 'fail')],
      }),
    );
    expect(strip[2]).toMatchObject({ status: 'failed', round: 1 });
  });

  test('a step that ran twice shows the options of its last run', () => {
    const strip = factoryRunStrip(
      buildFactoryRun({
        state: 'working',
        currentStep: 'implement',
        flowSteps,
        stepOptions: [options('implement', 'sonnet'), options('implement', 'opus')],
      }),
    );
    expect(strip[1]?.options?.model).toBe('opus');
    expect(strip[0]?.options).toBeUndefined();
  });

  test('no strip before the flow recorded its steps', () => {
    expect(factoryRunStrip(buildFactoryRun({ state: 'requested', flowSteps: [] }))).toEqual([]);
  });
});

describe('factoryRunGateChips', () => {
  test('no chips before any gate ran', () => {
    expect(factoryRunGateChips(t, buildFactoryRun({ state: 'working' }))).toEqual([]);
  });

  test('high risk lists its reasons', () => {
    const [risk] = factoryRunGateChips(
      t,
      buildFactoryRun({ risk: { headSha: 'h1', level: 'high', reasons: ['touches auth'] } }),
    );
    expect(risk).toMatchObject({ id: 'risk', tone: 'warn', detail: 'touches auth' });
  });

  test('a review of an older commit is stale', () => {
    const chips = factoryRunGateChips(
      t,
      buildFactoryRun({
        risk: { headSha: 'bbbbbbbbb', level: 'low', reasons: [] },
        reviews: [review('aaaaaaaaa', 'pass')],
      }),
    );
    expect(chips.find((c) => c.id === 'review')).toMatchObject({
      tone: 'pass',
      stale: true,
      detail: 'aaaaaaa',
    });
  });

  test('a review and proof that passed for the head commit have no chip', () => {
    const chips = factoryRunGateChips(
      t,
      buildFactoryRun({
        risk: { headSha: 'head', level: 'low', reasons: [] },
        reviews: [review('head', 'pass')],
        regressionProof: {
          headSha: 'head',
          carriedFrom: 'older',
          verdict: 'pass',
          ranAt: hoursAgo(1),
        },
      }),
    );
    expect(chips.map((c) => c.id)).toEqual(['risk']);
  });

  test('a failed review or proof keeps its chip', () => {
    const chips = factoryRunGateChips(
      t,
      buildFactoryRun({
        risk: { headSha: 'head', level: 'low', reasons: [] },
        reviews: [review('head', 'fail')],
        regressionProof: { headSha: 'head', verdict: 'fail', ranAt: hoursAgo(1) },
      }),
    );
    expect(chips.map((c) => [c.id, c.tone])).toEqual([
      ['risk', 'pass'],
      ['review', 'fail'],
      ['proof', 'fail'],
    ]);
  });

  test('a proof that passed for an older commit has no chip either', () => {
    const chips = factoryRunGateChips(
      t,
      buildFactoryRun({
        risk: { headSha: 'head', level: 'low', reasons: [] },
        regressionProof: { headSha: 'older', verdict: 'pass', ranAt: hoursAgo(1) },
      }),
    );
    expect(chips.map((c) => c.id)).toEqual(['risk']);
  });

  test('CI rounds that are over have no chip; running CI says which round', () => {
    const run = buildFactoryRun({ state: 'reviewing' });
    run.metrics = { ...run.metrics, ciRounds: 3, ciRed: 1, conflicts: 1 };
    expect(factoryRunGateChips(t, run).find((c) => c.id === 'ci')).toBeUndefined();
    expect(
      factoryRunGateChips(t, { ...run, state: 'waiting_ci' }).find((c) => c.id === 'ci'),
    ).toMatchObject({ label: 'CI running', detail: 'Round 4 · 1 red · 1 conflicts' });
  });

  test('a run whose checks passed and waits for the one it is stacked on does not say CI running', () => {
    const run = buildFactoryRun({
      state: 'waiting_ci',
      activeWait: { kind: 'blocker', issue: 772 },
    });
    expect(factoryRunGateChips(t, run).find((c) => c.id === 'ci')).toBeUndefined();
    expect(factoryBoardStateChip(t, run, true)?.label).toBe('Waiting for #772 to merge');
  });

  test('a problem is not a gate chip: the card shows it as its error icon', () => {
    const run = buildFactoryRun({ state: 'waiting_human', failureReason: 'tests timed out' });
    expect(factoryRunGateChips(t, run)).toEqual([]);
    expect(factoryRunProblem(t, run)).not.toBeNull();
  });

  test('a parked run without a commit says No commit, with the reason', () => {
    const run = buildFactoryRun({ state: 'waiting_human', failureReason: 'no change' });
    expect(factoryRunProblem(t, run)).toEqual({
      title: 'No commit',
      detail: 'No commit, but unsaved work in its checkout',
    });
  });

  test('a parked run whose commits were never pushed says Not pushed, not No commit (#542)', () => {
    const run = buildFactoryRun({ state: 'waiting_human', failureReason: 'not pushed' });
    expect(factoryRunProblem(t, run)).toEqual({
      title: 'Not pushed',
      detail: 'Committed in its checkout, but never pushed',
    });
  });

  test('a step that failed names the step; a known merge hold gets its own title', () => {
    const failed = buildFactoryRun({
      state: 'waiting_human',
      failureReason: 'tests timed out',
      currentStep: 'implement',
    });
    expect(factoryRunProblem(t, failed)).toEqual({
      title: 'Implement failed',
      detail: 'tests timed out',
    });
    const proof = buildFactoryRun({
      state: 'waiting_human',
      failureReason: 'regression-proof[regression_proof] failed: no test',
    });
    expect(factoryRunProblem(t, proof)).toMatchObject({ title: 'Regression proof failed' });
    const noReview = buildFactoryRun({ state: 'waiting_human', failureReason: 'no review' });
    expect(factoryRunProblem(t, noReview)).toMatchObject({ title: 'No review' });
  });

  test('CI that a GitHub limit kept from running names the limit and says what to do', () => {
    const budget = buildFactoryRun({
      state: 'waiting_human',
      currentStep: 'ci',
      failureReason:
        'wait_ci[ci] failed: Checks that need a person, not a code change: labeler (GitHub Actions budget exhausted, https://github.com/o/r/actions/runs/1)',
    });
    const problem = factoryRunProblem(t, budget);
    expect(problem?.title).toBe('CI blocked · Actions budget');
    expect(problem?.advice).toContain('No code change fixes this');
    expect(problem?.detail).toContain('GitHub Actions budget exhausted');

    const status = buildFactoryRun({
      state: 'waiting_human',
      currentStep: 'ci',
      failureReason:
        'wait_ci[ci] failed: Checks that need a person, not a code change: 0security (error: add a card)',
    });
    expect(factoryRunProblem(t, status)).toMatchObject({ title: 'CI blocked' });
  });

  test('a risk hold or a failed review has no problem: its own chip says it', () => {
    for (const failureReason of ['high risk', 'review failed']) {
      const run = buildFactoryRun({ state: 'waiting_human', failureReason });
      expect(factoryRunProblem(t, run)).toBeNull();
    }
  });

  test('a stopped run always says why: its risk, its failure, the hold, the questions', () => {
    const base = { state: 'waiting_human' } as const;
    const risky = buildFactoryRun({
      ...base,
      failureReason: 'high risk',
      controls: ['approve-merge'],
      risk: { headSha: 'h1', level: 'high', reasons: ['touches auth'] },
    });
    expect(factoryRunStopInfo(t, risky)).toMatchObject({
      title: 'High risk',
      detail: 'touches auth',
      advice: expect.stringContaining('approve'),
    });
    const failed = buildFactoryRun({
      state: 'failed',
      currentStep: 'implement',
      failureReason: 'The agent thread ended failed.',
    });
    expect(factoryRunStopInfo(t, failed)).toEqual({
      title: 'Implement failed',
      detail: 'The agent thread ended failed.',
    });
    const review = buildFactoryRun({ ...base, failureReason: 'review failed' });
    expect(factoryRunStopInfo(t, review).title).toBe('Review failed');
    const hold = {
      reason: 'needs a library',
      at: '2026-12-01',
      userId: 'u1',
      from: 'failed',
    } as const;
    expect(factoryRunStopInfo(t, buildFactoryRun({ state: 'on_hold', hold })).detail).toBe(
      'needs a library',
    );
    const asked = buildFactoryRun({
      state: 'needs_info',
      triage: { decision: 'needs_info', at: '2026-12-01', items: ['Which Safari version?'] },
    });
    expect(factoryRunStopInfo(t, asked).detail).toContain('Which Safari version?');
  });

  test("a risk hold's reason moves to the High risk chip's tooltip", () => {
    const run = buildFactoryRun({
      state: 'waiting_human',
      failureReason: 'high risk',
      risk: { headSha: 'h1', level: 'high', reasons: ['touches auth'] },
    });
    expect(isFactoryRunHeldForRisk(run)).toBe(true);
    expect(factoryRunGateChips(t, run)[0]).toMatchObject({
      id: 'risk',
      detail: 'Not merged: high risk, it needs you\ntouches auth',
    });
  });
});

describe('board chips carry what the card used to say in lines', () => {
  test('a queued run waits behind an issue: a neutral chip, red when it cannot start', () => {
    const behind = buildFactoryRun({
      state: 'requested',
      waitReason: { kind: 'paths-overlap', blockers: [47, 48] },
    });
    expect(factoryRunGateChips(t, behind)[0]).toMatchObject({
      id: 'wait',
      tone: 'neutral',
      label: 'Waiting for #47 +1 · same files',
      detail: 'Waiting for #47, #48: it works on the same files',
    });
    const blocked = buildFactoryRun({
      state: 'requested',
      waitReason: { kind: 'blocker-failed', blockers: [12] },
    });
    expect(factoryRunGateChips(t, blocked)[0]).toMatchObject({
      id: 'wait',
      tone: 'fail',
      label: 'Blocked by #12 · its run failed',
    });
  });

  test("triage's questions are the Needs info chip's tooltip", () => {
    const run = buildFactoryRun({
      state: 'needs_info',
      triage: { decision: 'needs_info', at: hoursAgo(1), items: ['a', 'b'] },
    });
    expect(factoryBoardStateChip(t, run, false)).toMatchObject({
      label: 'Needs info',
      detail: 'Triage asked 2 questions on the issue',
    });
  });

  test("a failed run's reason is the Failed chip's tooltip", () => {
    const run = buildFactoryRun({ state: 'failed', failureReason: 'tests timed out' });
    expect(factoryBoardStateChip(t, run, true)).toMatchObject({
      label: 'Failed',
      tone: 'danger',
      detail: 'tests timed out',
    });
  });
});

describe('factoryRunFallbackTitle', () => {
  test("a run with no thread is named by its issue's title once the run read it", () => {
    const named = buildFactoryRun({ issueNumber: 490, issueTitle: 'Client stores' });
    expect(factoryRunFallbackTitle(t, named)).toBe('#490 Client stores');
    const unnamed = buildFactoryRun({ issueNumber: 490, issueTitle: null });
    expect(factoryRunFallbackTitle(t, unnamed)).toBe('Issue #490');
  });
});

describe('the state chip says what the run waits for (activeWait, #619)', () => {
  const waiting = (
    activeWait: FactoryRun['activeWait'],
    state: FactoryRun['state'] = 'reviewing',
  ) => buildFactoryRun({ state, currentStep: 'merge', completedAt: null, activeWait });

  test('waiting for the merge lane names the run that holds it', () => {
    const run = waiting({ kind: 'merge-lane', behindIssue: 591 });
    expect(factoryBoardStateChip(t, run, true)).toMatchObject({
      label: 'Waiting for merge lane (behind #591)',
      tone: 'info',
    });
    expect(factoryRunStateChip(t, waiting({ kind: 'merge-lane', behindIssue: null })).label).toBe(
      'Waiting for merge lane',
    );
  });

  test('needs approval, even in the column that waits for a person', () => {
    expect(
      factoryBoardStateChip(
        t,
        waiting({ kind: 'needs-approval', lane: null }, 'waiting_human'),
        true,
      ),
    ).toMatchObject({ label: 'Needs approval', tone: 'warning' });
  });

  test('needs approval while still behind the merge lane says it waits for the lane first', () => {
    const chip = factoryBoardStateChip(
      t,
      waiting({ kind: 'needs-approval', lane: { behindIssue: 591 } }),
      true,
    );
    expect(chip?.label).toBe('Needs approval');
    expect(chip?.detail).toContain('behind #591');
  });

  test('merging with CI running lists the pending checks in the tooltip', () => {
    const chip = factoryBoardStateChip(
      t,
      waiting({ kind: 'merging-ci', pendingChecks: ['security', 'e2e'] }, 'merging'),
      true,
    );
    expect(chip?.label).toBe('Merging · CI running');
    expect(chip?.detail).toContain('security, e2e');
  });

  test("in GitHub's merge queue, with its position when GitHub gave one", () => {
    expect(
      factoryRunStateChip(t, waiting({ kind: 'merge-queue', position: 2 }, 'merging')).label,
    ).toBe("In GitHub's merge queue · #2");
    expect(
      factoryRunStateChip(t, waiting({ kind: 'merge-queue', position: null }, 'merging')).label,
    ).toBe("In GitHub's merge queue");
  });

  test('waiting for GitHub names the reset time when known, and why it waits (#771)', () => {
    const resetAt = '2026-12-16T04:00:00.000Z';
    const time = new Date(resetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const limited = waiting({ kind: 'github', cause: 'rate-limited', resetAt }, 'waiting_ci');
    const chip = factoryBoardStateChip(t, limited, true);
    expect(chip).toMatchObject({ label: `Waiting for GitHub until ${time}`, tone: 'info' });
    expect(chip?.detail).toContain('API rate limit');

    const failed = factoryRunStateChip(
      t,
      waiting({ kind: 'github', cause: 'transient', resetAt: null }, 'waiting_ci'),
    );
    expect(failed.label).toBe('Waiting for GitHub');
    expect(failed.detail).toContain('did not answer');
  });

  test('no wait: the state labels as before', () => {
    expect(factoryBoardStateChip(t, waiting(null), true)).toMatchObject({ label: 'In review' });
    expect(factoryRunStateChip(t, waiting(undefined, 'merging')).label).toBe('In the merge lane');
  });
});

describe('factoryRunStateChip', () => {
  test('the states one column holds read apart', () => {
    expect(factoryRunStateChip(t, buildFactoryRun({ state: 'failed' }))).toEqual({
      label: 'Failed',
      tone: 'danger',
    });
    expect(factoryRunStateChip(t, buildFactoryRun({ state: 'waiting_human' })).tone).toBe(
      'warning',
    );
    expect(factoryRunStateChip(t, buildFactoryRun({ state: 'merged' }))).toEqual({
      label: 'Merged',
      tone: 'success',
    });
  });

  test('a too-large issue, and one the factory split', () => {
    const triage = { decision: 'too_big' as const, at: hoursAgo(1), items: ['a', 'b'] };
    expect(factoryRunStateChip(t, buildFactoryRun({ state: 'needs_info', triage })).label).toBe(
      'Too big',
    );
    expect(
      factoryRunStateChip(
        t,
        buildFactoryRun({ state: 'done', triage: { ...triage, splitInto: [40, 41] } }),
      ),
    ).toEqual({ label: 'Split', tone: 'info' });
  });

  test('an issue whose work existing issues track is not "Done"', () => {
    const triage = {
      decision: 'too_big' as const,
      at: hoursAgo(1),
      items: [],
      existing: [542, 544],
    };
    expect(factoryRunStateChip(t, buildFactoryRun({ state: 'done', triage }))).toEqual({
      label: 'Tracked #542 +1',
      tone: 'info',
    });
    expect(
      factoryRunStateChip(
        t,
        buildFactoryRun({ state: 'done', triage: { ...triage, existing: [7] } }),
      ).label,
    ).toBe('Tracked #7');
    expect(factoryRunWaitingText(t, buildFactoryRun({ state: 'done', triage }))).toBe(
      'Tracked by #542, #544',
    );
  });

  test('an issue triage found already done: closed, or left to a person', () => {
    const triage = { decision: 'already_done' as const, at: hoursAgo(1), items: ['PR 505'] };
    expect(factoryRunStateChip(t, buildFactoryRun({ state: 'done', triage }))).toEqual({
      label: 'Already done',
      tone: 'success',
    });
    expect(factoryRunStateChip(t, buildFactoryRun({ state: 'needs_info', triage }))).toEqual({
      label: 'Already done',
      tone: 'warning',
    });
    expect(factoryRunWaitingText(t, buildFactoryRun({ state: 'done', triage }))).toBe(
      'Already done: the factory closed the issue',
    );
    expect(factoryRunWaitingText(t, buildFactoryRun({ state: 'needs_info', triage }))).toBe(
      'Triage found it already done; close the issue if you agree',
    );
  });
});

describe('factoryBoardStateChip', () => {
  test('a thread card leaves out the states its icon and column already show', () => {
    for (const state of ['working', 'waiting_human', 'stopped'] as const) {
      expect(factoryBoardStateChip(t, buildFactoryRun({ state }), true)).toBeNull();
    }
    expect(factoryBoardStateChip(t, buildFactoryRun({ state: 'failed' }), true)?.label).toBe(
      'Failed',
    );
    expect(factoryBoardStateChip(t, buildFactoryRun({ state: 'fixing' }), true)?.label).toBe(
      'Agent fixing',
    );
  });

  test('a run waiting in the queue has no "In queue" chip: its column says it', () => {
    expect(factoryBoardStateChip(t, buildFactoryRun({ state: 'requested' }), false)).toBeNull();
    expect(factoryBoardStateChip(t, buildFactoryRun({ state: 'queued' }), false)?.label).toBe(
      'Queued',
    );
  });

  test('a card with no thread has a clock for its icon, so it keeps the chip', () => {
    const run = buildFactoryRun({ state: 'stopped', threadIds: ['t1'] });
    expect(factoryBoardStateChip(t, run, false)?.label).toBe('Stopped');
  });

  test('a run stopped before any agent ran says it never started, and how', () => {
    const queued = buildFactoryRun({ state: 'stopped', threadIds: [], admittedAt: null });
    expect(factoryBoardStateChip(t, queued, false)).toMatchObject({
      label: 'Not started',
      detail: expect.stringContaining('Taken out of the queue'),
    });
    const admitted = buildFactoryRun({
      state: 'stopped',
      threadIds: [],
      admittedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(factoryBoardStateChip(t, admitted, false)?.detail).toContain('before its first step');
  });

  test('a run stopped after its triage ran is not "Not started"', () => {
    // The triage's thread is named by its answer, not by `threadIds` (#532).
    const answered = buildFactoryRun({
      state: 'stopped',
      threadIds: [],
      admittedAt: '2026-01-01T00:00:00.000Z',
      triage: { decision: 'needs_info', at: hoursAgo(1), items: ['a?'], threadId: 'triage-thread' },
    });
    expect(factoryBoardStateChip(t, answered, false)?.label).toBe('Stopped');
    const working = buildFactoryRun({
      state: 'stopped',
      threadIds: [],
      roleThreads: [{ role: 'triage', threadId: 'triage-thread', startedAt: hoursAgo(1) }],
    });
    expect(factoryBoardStateChip(t, working, false)?.label).toBe('Stopped');
  });

  test('waiting for you is the column itself, with or without a thread', () => {
    expect(factoryBoardStateChip(t, buildFactoryRun({ state: 'waiting_human' }), false)).toBeNull();
  });
});

describe('factoryRunWaitingText', () => {
  test('a queued issue waits on shared paths', () => {
    expect(
      factoryRunWaitingText(
        t,
        buildFactoryRun({
          state: 'requested',
          waitReason: { kind: 'paths-overlap', blockers: [47] },
        }),
      ),
    ).toBe('Waiting for #47: it works on the same files');
  });

  test('triage asked two questions', () => {
    expect(
      factoryRunWaitingText(
        t,
        buildFactoryRun({
          state: 'needs_info',
          triage: { decision: 'needs_info', at: hoursAgo(1), items: ['a?', 'b?'] },
        }),
      ),
    ).toBe('Triage asked 2 questions on the issue');
  });

  test('a spec writer asked three questions (factory-spec-stage)', () => {
    const questions = ['Which menu?', 'Undo?', 'Every device?'].map((question) => ({
      question,
      options: [],
    }));
    const run = buildFactoryRun({
      state: 'needs_spec',
      spec: { threadId: 't-spec', revision: 1, latest: { status: 'questions', questions } },
    });
    expect(factoryRunWaitingText(t, run)).toBe('The spec has 3 open questions');
    expect(factoryBoardColumn(run.state)).toBe('needs_person');
  });

  test('a spec draft waits for approval', () => {
    const run = buildFactoryRun({
      state: 'needs_spec',
      spec: {
        threadId: 't-spec',
        revision: 2,
        latest: {
          status: 'draft',
          spec: buildFactorySpec({ decisions: [] }),
        },
      },
    });
    expect(factoryRunWaitingText(t, run)).toBe('A spec waits for approval');
  });

  test('a proposed split, and an issue the factory split', () => {
    expect(
      factoryRunWaitingText(
        t,
        buildFactoryRun({
          state: 'needs_info',
          triage: { decision: 'too_big', at: hoursAgo(1), items: ['Schema', 'Screen', 'Docs'] },
        }),
      ),
    ).toBe('Triage proposed a split into 3 parts');
    expect(
      factoryRunWaitingText(
        t,
        buildFactoryRun({
          state: 'done',
          triage: { decision: 'too_big', at: hoursAgo(1), items: ['a', 'b'], splitInto: [40, 41] },
        }),
      ),
    ).toBe('Split into #40, #41');
    expect(factoryRunWaitingText(t, buildFactoryRun({ state: 'done' }))).toBeNull();
    expect(
      factoryRunWaitingText(
        t,
        buildFactoryRun({
          state: 'done',
          triage: { decision: 'too_big', at: hoursAgo(1), items: [], existing: [461, 462] },
        }),
      ),
    ).toBe('Tracked by #461, #462');
  });

  test('failed and no-change runs', () => {
    expect(
      factoryRunWaitingText(t, buildFactoryRun({ state: 'failed', failureReason: 'disk full' })),
    ).toBe('disk full');
    expect(factoryRunWaitingText(t, buildFactoryRun({ state: 'no_change' }))).toContain(
      'Nothing to change',
    );
  });

  test('a parked run gives its recorded reason, or that it waits for a person', () => {
    const parked = (failureReason: string | null) =>
      factoryRunWaitingText(t, buildFactoryRun({ state: 'waiting_human', failureReason }));
    expect(parked('high risk')).toBe('Not merged: high risk, it needs you');
    expect(parked('no change')).toContain('unsaved work');
    expect(parked(null)).toBe('Waiting for a person');
  });

  test('a moving run has nothing to explain', () => {
    expect(factoryRunWaitingText(t, buildFactoryRun({ state: 'working' }))).toBeNull();
  });
});

describe('filterFactoryRuns activeOnly', () => {
  test('hides the runs nobody has to look at and keeps the order', () => {
    const runs = (
      ['merged', 'failed', 'no_change', 'working', 'stopped', 'waiting_human', 'done'] as const
    ).map((state) => ({ ...buildFactoryRun({ id: state, state }), projectId: 'p1' }));
    const kept = filterFactoryRuns(runs, {
      search: '',
      caseSensitive: false,
      states: new Set(),
      projectIds: new Set(),
      projectNameById: new Map(),
      activeOnly: true,
    });
    // `done` is settled too (openspec factory-run-vocabulary): a run without an issue that finished.
    expect(kept.map((run) => run.id)).toEqual(['waiting_human', 'working', 'failed']);
  });
});

describe('factoryRunTitle', () => {
  const threadTitle = '[Factory] #490 Client stores (old name)';

  test("a run is named by its ticket's title, not its thread's", () => {
    const run = buildFactoryRun({ issueNumber: 490, issueTitle: 'Client stores' });
    expect(factoryRunTitle(t, run, threadTitle)).toBe('#490 Client stores');
  });

  test("without the ticket's title it falls back to the thread's, then the issue number", () => {
    const run = buildFactoryRun({ issueNumber: 490, issueTitle: null });
    expect(factoryRunTitle(t, run, threadTitle)).toBe(threadTitle);
    expect(factoryRunTitle(t, run, undefined)).toBe('Issue #490');
  });
});
