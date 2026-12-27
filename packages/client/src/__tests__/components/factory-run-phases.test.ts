/** EXPERIMENT: the phases board's and the stepper list's placement of runs. */
import { describe, expect, test } from 'bun:test';

import type { FactoryRun } from '@funny/shared/contracts/factory';

import {
  countFactoryRunStages,
  factoryPhaseCardShowsStage,
  layoutFactoryPhaseColumns,
  layoutFactoryPhases,
  placeFactoryRunPhases,
  sortFactoryRunsByAttention,
  stagesOfPhase,
} from '@/components/factory-board/run-phases';
import { buildFactoryRun } from '@/data/factory/testing';

const FLOW = ['triage', 'implement', 'ci', 'review', 'merge'];
const at = (hours: number) => new Date(Date.UTC(2026, 11, 10) - hours * 3600_000).toISOString();
let n = 0;
const run = (state: FactoryRun['state'], over: Partial<FactoryRun> = {}) => {
  n += 1;
  return buildFactoryRun({
    id: `r${n}`,
    issueNumber: n,
    state,
    flowSteps: FLOW,
    startedAt: at(10),
    admittedAt: at(5),
    completedAt: null,
    ...over,
  });
};

describe('placeFactoryRunPhases', () => {
  test('a blocked run stays in the stage of its current step', () => {
    const failedCi = run('failed', { currentStep: 'ci' });
    const needsInfo = run('needs_info', { currentStep: null });
    const highRisk = run('waiting_human', { currentStep: 'merge' });
    const held = run('on_hold', { currentStep: 'review' });
    const placed = placeFactoryRunPhases([failedCi, needsInfo, highRisk, held]);
    expect(placed.get(failedCi.id)).toMatchObject({
      stage: 'ci',
      phase: 'verify',
      attention: 'needs_you',
    });
    expect(placed.get(needsInfo.id)).toMatchObject({ stage: 'triage', phase: 'build' });
    expect(placed.get(highRisk.id)).toMatchObject({ phase: 'land', attention: 'needs_you' });
    expect(placed.get(held.id)).toMatchObject({ phase: 'verify', attention: 'waiting' });
  });

  test('a run waiting for the one it is stacked on waits in CI; one whose checks run moves', () => {
    const over = { currentStep: 'ci' };
    const checking = run('waiting_ci', over);
    const stacked = run('waiting_ci', { ...over, activeWait: { kind: 'blocker', issue: 772 } });
    const placed = placeFactoryRunPhases([checking, stacked]);
    expect(placed.get(checking.id)).toMatchObject({ stage: 'ci', attention: 'moving' });
    expect(placed.get(stacked.id)).toMatchObject({ stage: 'ci', attention: 'waiting' });
  });

  test('moving runs follow the board column', () => {
    const working = run('working', { currentStep: 'implement' });
    const merged = run('merged', { completedAt: at(1) });
    const { grid } = layoutFactoryPhases([working, merged]);
    expect(grid.moving.build).toEqual([working]);
    expect(grid.moving.done).toEqual([merged]);
  });
});

describe('sortFactoryRunsByAttention', () => {
  test('needs-you first, longest stuck first, finished runs last', () => {
    const moving = run('working', { currentStep: 'implement', admittedAt: at(9) });
    const recentAsk = run('failed', { currentStep: 'ci', completedAt: at(1) });
    const oldAsk = run('needs_info', { currentStep: 'triage', admittedAt: at(8) });
    const merged = run('merged', { completedAt: at(2) });
    const runs = [merged, moving, recentAsk, oldAsk];
    const sorted = sortFactoryRunsByAttention(runs, placeFactoryRunPhases(runs));
    expect(sorted.map((r) => r.id)).toEqual([oldAsk.id, recentAsk.id, moving.id, merged.id]);
  });
});

describe('countFactoryRunStages', () => {
  test('counts the runs that need a person apart from the ones that wait', () => {
    const runs = [
      run('reviewing', { currentStep: 'review' }),
      run('failed', { currentStep: 'review' }),
      run('on_hold', { currentStep: 'review' }),
    ];
    const review = countFactoryRunStages(placeFactoryRunPhases(runs)).find(
      (count) => count.stage === 'review',
    );
    // A failed run needs a person; one on hold waits: "blocked" no longer mixes them.
    expect(review).toEqual({ stage: 'review', total: 3, waiting: 1, needsYou: 1 });
  });
});

describe('stagesOfPhase', () => {
  test('names the stages each phase groups, in pipeline order', () => {
    expect(stagesOfPhase('build')).toEqual(['triage', 'implementing']);
    expect(stagesOfPhase('verify')).toEqual(['pr', 'ci', 'review']);
    expect(stagesOfPhase('queue')).toEqual(['queue']);
  });
});

describe('layoutFactoryPhases order', () => {
  const ids = (list: { id: string }[]) => list.map((r) => r.id);

  test('needs you: the latest first', () => {
    const recent = run('failed', { currentStep: 'ci', completedAt: at(1) });
    const old = run('failed', { currentStep: 'review', completedAt: at(7) });
    const { grid } = layoutFactoryPhases([recent, old]);
    expect(ids(grid.needs_you.verify)).toEqual([recent.id, old.id]);
  });

  test('moving: the latest first, whatever its stage', () => {
    const prNew = run('pr_open', { currentStep: 'ci', admittedAt: at(1) });
    const prOld = run('pr_open', { currentStep: 'ci', admittedAt: at(6) });
    const review = run('reviewing', { currentStep: 'review', admittedAt: at(0.5) });
    const { grid, placement } = layoutFactoryPhases([prNew, prOld, review]);
    expect(placement.get(review.id)?.stage).toBe('review');
    expect(ids(grid.moving.verify)).toEqual([review.id, prNew.id, prOld.id]);
  });

  test('queue: the latest sent first, not the order the factory takes them in', () => {
    const queued = (hours: number, queueOrder: number) =>
      run('requested', {
        currentStep: null,
        flowSteps: [],
        startedAt: at(hours),
        admittedAt: null,
        queueOrder,
      });
    const older = queued(9, 1);
    const newer = queued(2, 2);
    const { grid } = layoutFactoryPhases([older, newer]);
    expect(ids(grid.moving.queue)).toEqual([newer.id, older.id]);
  });

  test('done: the latest first', () => {
    const older = run('merged', { completedAt: at(5) });
    const newer = run('merged', { completedAt: at(1) });
    const { grid } = layoutFactoryPhases([older, newer]);
    expect(ids(grid.moving.done)).toEqual([newer.id, older.id]);
  });
});

describe('factoryPhaseCardShowsStage', () => {
  test('only where the column does not already say it, or the run stopped', () => {
    expect(factoryPhaseCardShowsStage({ attention: 'moving', phase: 'queue' })).toBe(false);
    expect(factoryPhaseCardShowsStage({ attention: 'moving', phase: 'done' })).toBe(false);
    // Land has two stages (Merge, Delivery): the card says which.
    expect(factoryPhaseCardShowsStage({ attention: 'moving', phase: 'land' })).toBe(true);
    expect(factoryPhaseCardShowsStage({ attention: 'moving', phase: 'build' })).toBe(true);
    expect(factoryPhaseCardShowsStage({ attention: 'needs_you', phase: 'land' })).toBe(true);
    expect(factoryPhaseCardShowsStage({ attention: 'waiting', phase: 'queue' })).toBe(true);
  });
});

describe('layoutFactoryPhaseColumns', () => {
  test('every stopped run goes to Stopped, needs-you apart from waiting, the latest first', () => {
    const failedCi = run('failed', { currentStep: 'ci', completedAt: at(1) });
    const needsInfo = run('needs_info', { currentStep: 'triage', completedAt: at(4) });
    const held = run('on_hold', { currentStep: 'review', admittedAt: at(2) });
    const working = run('working', { currentStep: 'implement' });
    const { stopped, phases, placement } = layoutFactoryPhaseColumns([
      failedCi,
      needsInfo,
      held,
      working,
    ]);
    expect(stopped.needs_you.map((r) => r.id)).toEqual([failedCi.id, needsInfo.id]);
    expect(stopped.waiting.map((r) => r.id)).toEqual([held.id]);
    // The phases hold only what moves; the card still knows where a stopped run stopped.
    expect(phases.build.map((r) => r.id)).toEqual([working.id]);
    expect(phases.verify).toEqual([]);
    expect(placement.get(failedCi.id)?.stage).toBe('ci');
  });
});

describe('the PR and CI stages', () => {
  test('a run waiting for its checks is in CI; one opening its pull request or proving is in PR', () => {
    const waitingCi = run('waiting_ci', { currentStep: 'ci' });
    const retryingCi = run('pr_open', { currentStep: 'ci.before_retry' });
    const opening = run('pr_open', { currentStep: 'pull-request' });
    const proving = run('pr_open', { currentStep: 'regression-proof' });
    const placed = placeFactoryRunPhases([waitingCi, retryingCi, opening, proving]);
    expect(placed.get(waitingCi.id)?.stage).toBe('ci');
    expect(placed.get(retryingCi.id)?.stage).toBe('ci');
    expect(placed.get(opening.id)?.stage).toBe('pr');
    expect(placed.get(proving.id)?.stage).toBe('pr');
  });
});

describe('the Land stages', () => {
  test('a run the factory is merging is in Merge; one whose pull request waits for its merge is in Delivery', () => {
    const merging = run('merging', { currentStep: 'merge' });
    const delivering = {
      ...run('waiting_human', { currentStep: 'merge', prUrl: 'https://github.com/a/b/pull/9' }),
      delivery: true,
    };
    const placed = placeFactoryRunPhases([merging, delivering]);
    expect(placed.get(merging.id)).toMatchObject({
      stage: 'merge',
      phase: 'land',
      attention: 'moving',
    });
    expect(placed.get(delivering.id)).toMatchObject({
      stage: 'delivery',
      phase: 'land',
      attention: 'moving',
    });
    expect(stagesOfPhase('land')).toEqual(['merge', 'delivery']);
  });
});
