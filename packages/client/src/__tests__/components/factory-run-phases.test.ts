/** EXPERIMENT: the phases board's and the stepper list's placement of runs. */
import { describe, expect, test } from 'bun:test';

import type { FactoryRun } from '@funny/shared/contracts/factory';

import {
  countFactoryRunStages,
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
      stage: 'pr',
      phase: 'verify',
      attention: 'needs_you',
    });
    expect(placed.get(needsInfo.id)).toMatchObject({ stage: 'triage', phase: 'build' });
    expect(placed.get(highRisk.id)).toMatchObject({ phase: 'land', attention: 'needs_you' });
    expect(placed.get(held.id)).toMatchObject({ phase: 'verify', attention: 'waiting' });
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
    expect(stagesOfPhase('verify')).toEqual(['pr', 'review']);
    expect(stagesOfPhase('queue')).toEqual(['queue']);
  });
});
