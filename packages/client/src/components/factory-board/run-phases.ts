/**
 * EXPERIMENT: the two questions the 10-column board mixes, asked apart.
 *
 * - The run's stage: where in the pipeline it is (queue, triage, implementing,
 *   PR, review, merge, done), kept even when it is blocked.
 * - Its attention: whether it needs a person, is moving, or waits.
 *
 * The phases board groups the stages into five phases; the stepper list shows
 * the stages one by one. Both read the run's column from `placeFactoryRuns`,
 * so a run is never placed differently than on the board.
 */
import type { FactoryRun } from '@funny/shared/contracts/factory';

import {
  compareFactoryQueueOrder,
  type FactoryBoardColumnId,
  factoryRunActivityAt,
  placeFactoryRuns,
} from './board-columns';
import { stageOfStep } from './step-stage';
import { timeInCurrentStep } from './step-timings';

/** The pipeline's stages, left to right: the board's stage columns, without the blocked ones. */
export type FactoryRunStage =
  | 'queue'
  | 'triage'
  | 'implementing'
  | 'pr'
  | 'ci'
  | 'review'
  | 'merge'
  | 'delivery'
  | 'done';

export const FACTORY_RUN_STAGES: readonly FactoryRunStage[] = [
  'queue',
  'triage',
  'implementing',
  'pr',
  'ci',
  'review',
  'merge',
  'delivery',
  'done',
];

export type FactoryRunPhase = 'queue' | 'build' | 'verify' | 'land' | 'done';

export const FACTORY_RUN_PHASES: readonly FactoryRunPhase[] = [
  'queue',
  'build',
  'verify',
  'land',
  'done',
];

const PHASE_OF_STAGE: Record<FactoryRunStage, FactoryRunPhase> = {
  queue: 'queue',
  triage: 'build',
  implementing: 'build',
  pr: 'verify',
  ci: 'verify',
  review: 'verify',
  merge: 'land',
  delivery: 'land',
  done: 'done',
};

/** The stages a phase groups, in pipeline order (Build: triage, implementing). */
export function stagesOfPhase(phase: FactoryRunPhase): FactoryRunStage[] {
  return FACTORY_RUN_STAGES.filter((stage) => PHASE_OF_STAGE[stage] === phase);
}

export type FactoryRunAttention = 'needs_you' | 'moving' | 'waiting';

export const FACTORY_RUN_ATTENTIONS: readonly FactoryRunAttention[] = [
  'needs_you',
  'moving',
  'waiting',
];

export interface FactoryRunPlacement {
  /** The board's own column: the exact step the phases board's card shows. */
  column: FactoryBoardColumnId;
  stage: FactoryRunStage;
  phase: FactoryRunPhase;
  attention: FactoryRunAttention;
}

/** The stage each stage column is; the blocked columns are none. */
const STAGE_OF_COLUMN: Partial<Record<FactoryBoardColumnId, FactoryRunStage>> = {
  queue: 'queue',
  triage: 'triage',
  implementing: 'implementing',
  pr: 'pr',
  review: 'review',
  merge: 'merge',
  // A pull request open toward its destination, waiting for its merge (openspec factory-delivery).
  delivery: 'delivery',
  done: 'done',
};

/**
 * The stage a blocked run stopped in: its current step's, else the one its
 * state implies (a triage question is in triage; a run that never got a step
 * waits in the queue; anything else was being built).
 */
function blockedStage(
  run: Pick<FactoryRun, 'state' | 'currentStep' | 'flowSteps'>,
): FactoryRunStage {
  const fromStep = run.currentStep ? stageOfStep(run.currentStep) : null;
  const stage = fromStep ? STAGE_OF_COLUMN[fromStep] : undefined;
  if (stage) return stage;
  if (run.state === 'needs_info' || run.state === 'needs_spec' || run.state === 'done') {
    return 'triage';
  }
  if (run.flowSteps.length === 0) return 'queue';
  return 'implementing';
}

/**
 * The board's PR column is two stages here: CI while the run waits for its
 * checks (or its current step is `ci`), PR for the pull request and its
 * regression proof.
 */
function splitCi(
  stage: FactoryRunStage,
  run: Pick<FactoryRun, 'state' | 'currentStep'>,
): FactoryRunStage {
  if (stage !== 'pr') return stage;
  const step = run.currentStep?.replace(/\.before_retry$/, '');
  return run.state === 'waiting_ci' || step === 'ci' ? 'ci' : 'pr';
}

function attentionOf(column: FactoryBoardColumnId): FactoryRunAttention {
  if (column === 'needs_person') return 'needs_you';
  if (column === 'on_hold') return 'waiting';
  return 'moving';
}

/** Each listed run's stage, phase and attention. */
export function placeFactoryRunPhases<R extends FactoryRun>(
  runs: readonly R[],
): Map<string, FactoryRunPlacement> {
  const columns = placeFactoryRuns(runs);
  const placed = new Map<string, FactoryRunPlacement>();
  for (const run of runs) {
    const column = columns.get(run.id)!;
    const stage = splitCi(STAGE_OF_COLUMN[column] ?? blockedStage(run), run);
    placed.set(run.id, placementOf(column, stage));
  }
  return placed;
}

/**
 * One object per place: a run that stays where it was gets the same object on
 * every layout, so its memoized card is not rendered again on each poll.
 */
const PLACEMENTS = new Map<string, FactoryRunPlacement>();

function placementOf(
  column: FactoryRunPlacement['column'],
  stage: FactoryRunStage,
): FactoryRunPlacement {
  const key = `${column}:${stage}`;
  let placement = PLACEMENTS.get(key);
  if (!placement) {
    placement = Object.freeze({
      column,
      stage,
      phase: PHASE_OF_STAGE[stage],
      attention: attentionOf(column),
    });
    PLACEMENTS.set(key, placement);
  }
  return placement;
}

type PhaseGrid<R> = Record<FactoryRunAttention, Record<FactoryRunPhase, R[]>>;

export interface FactoryPhasesLayout<R> {
  grid: PhaseGrid<R>;
  placement: Map<string, FactoryRunPlacement>;
}

/**
 * Since when the run is where it is: the start of its current step (or, waiting
 * for it, the end of the last one), else its latest activity.
 */
export function factoryRunStateSince(
  run: Pick<
    FactoryRun,
    'state' | 'currentStep' | 'stepTimings' | 'completedAt' | 'admittedAt' | 'startedAt'
  >,
): number {
  return timeInCurrentStep(run)?.since ?? factoryRunActivityAt(run);
}

/**
 * Whether a phases board card names its stage: when the row is not Moving (the
 * chip then also says why it stopped), or the phase has several stages (Build:
 * Triage or Implement). A moving run in Queue, Land or Done is where its column says.
 */
export function factoryPhaseCardShowsStage(
  place: Pick<FactoryRunPlacement, 'attention' | 'phase'>,
): boolean {
  return place.attention !== 'moving' || stagesOfPhase(place.phase).length > 1;
}

const STAGE_RANK = new Map(FACTORY_RUN_STAGES.map((stage, index) => [stage, index]));

/**
 * A cell's order, what asks for attention on top:
 *
 * - Needs you and Waiting: the longest there first (the oldest wait is the most urgent, or forgotten).
 * - Moving in Queue: the order the factory takes them in.
 * - Moving in Build, Verify, Land: the furthest stage first (about to leave the
 *   phase), then the longest in its step (getting stuck).
 * - Done: the latest first (what you want to check).
 */
function comparePhaseCell<R extends FactoryRun>(
  attention: FactoryRunAttention,
  phase: FactoryRunPhase,
  placement: ReadonlyMap<string, FactoryRunPlacement>,
): (a: R, b: R) => number {
  const since = factoryRunStateSince;
  if (attention !== 'moving') return (a, b) => since(a) - since(b);
  if (phase === 'queue') return compareFactoryQueueOrder;
  if (phase === 'done') return (a, b) => factoryRunActivityAt(b) - factoryRunActivityAt(a);
  const rank = (run: R) => STAGE_RANK.get(placement.get(run.id)!.stage) ?? 0;
  return (a, b) => rank(b) - rank(a) || since(a) - since(b);
}

/** The phases board's cells: attention rows by phase columns, each in its own order (`comparePhaseCell`). */
export function layoutFactoryPhases<R extends FactoryRun>(
  runs: readonly R[],
): FactoryPhasesLayout<R> {
  const emptyRow = (): Record<FactoryRunPhase, R[]> => ({
    queue: [],
    build: [],
    verify: [],
    land: [],
    done: [],
  });
  const grid: PhaseGrid<R> = { needs_you: emptyRow(), moving: emptyRow(), waiting: emptyRow() };
  const placement = placeFactoryRunPhases(runs);
  for (const run of runs) {
    const { attention, phase } = placement.get(run.id)!;
    grid[attention][phase].push(run);
  }
  for (const attention of FACTORY_RUN_ATTENTIONS) {
    for (const phase of FACTORY_RUN_PHASES) {
      grid[attention][phase].sort(comparePhaseCell<R>(attention, phase, placement));
    }
  }
  return { grid, placement };
}

/** The runs that stopped: the ones a person has to act on apart from the ones that wait. */
export type FactoryStoppedRuns<R> = Record<Exclude<FactoryRunAttention, 'moving'>, R[]>;

export interface FactoryPhaseColumns<R> {
  /** The Stopped column's two groups, each the longest there first. */
  stopped: FactoryStoppedRuns<R>;
  /** The phase columns: the moving runs only, each in its cell's order. */
  phases: Record<FactoryRunPhase, R[]>;
  placement: Map<string, FactoryRunPlacement>;
}

/**
 * The phases board's columns: one Stopped column for every run that needs a
 * person or waits, whatever phase it stopped in (its card says which), then
 * the five phases with the runs that move.
 */
export function layoutFactoryPhaseColumns<R extends FactoryRun>(
  runs: readonly R[],
): FactoryPhaseColumns<R> {
  const { grid, placement } = layoutFactoryPhases(runs);
  const stoppedOf = (attention: 'needs_you' | 'waiting') =>
    FACTORY_RUN_PHASES.flatMap((phase) => grid[attention][phase]).sort(
      (a, b) => factoryRunStateSince(a) - factoryRunStateSince(b),
    );
  return {
    stopped: { needs_you: stoppedOf('needs_you'), waiting: stoppedOf('waiting') },
    phases: grid.moving,
    placement,
  };
}

const ATTENTION_RANK: Record<FactoryRunAttention, number> = { needs_you: 0, waiting: 1, moving: 2 };

/**
 * The stepper list's order: what needs a person first, then what waits, then
 * what moves, each longest-untouched first; finished runs last, newest first.
 */
export function sortFactoryRunsByAttention<R extends FactoryRun>(
  runs: readonly R[],
  placement: ReadonlyMap<string, FactoryRunPlacement>,
): R[] {
  const rank = (run: R) => {
    const place = placement.get(run.id)!;
    return place.stage === 'done' && place.attention === 'moving'
      ? 3
      : ATTENTION_RANK[place.attention];
  };
  return [...runs].sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    const age = factoryRunActivityAt(a) - factoryRunActivityAt(b);
    return rank(a) === 3 ? -age : age;
  });
}

export interface FactoryStageCount {
  stage: FactoryRunStage;
  total: number;
  /** Of those, the ones that wait (on hold, on other issues): they move on without a person. */
  waiting: number;
  needsYou: number;
}

/** The funnel strip: how many runs are in each stage, how many need a person, how many wait. */
export function countFactoryRunStages(
  placement: ReadonlyMap<string, FactoryRunPlacement>,
): FactoryStageCount[] {
  const counts = new Map<FactoryRunStage, FactoryStageCount>(
    FACTORY_RUN_STAGES.map((stage) => [stage, { stage, total: 0, waiting: 0, needsYou: 0 }]),
  );
  for (const place of placement.values()) {
    const count = counts.get(place.stage)!;
    count.total += 1;
    if (place.attention === 'waiting') count.waiting += 1;
    if (place.attention === 'needs_you') count.needsYou += 1;
  }
  return [...counts.values()];
}

/** How long the run has been where it is: since its latest activity. */
export function factoryRunIdleMs(run: FactoryRun, now: number): number {
  return Math.max(0, now - factoryRunActivityAt(run));
}
