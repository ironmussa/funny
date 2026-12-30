/**
 * Which column of the factory board a run is in, and how each column orders
 * its runs (openspec factory-pipeline-board, D1). Read from the run's state,
 * never from its thread's stage, which folds every active step into one.
 */
import type {
  FactoryQueueLane,
  FactoryRun,
  FactoryRunState,
} from '@funny/shared/contracts/factory';

import { factoryLaneKey, isFactoryRunStoppedAfterFailure } from '@/lib/factory-run-labels';

export type FactoryBoardColumnId =
  | 'queue'
  | 'triage'
  | 'implementing'
  | 'pr'
  | 'review'
  | 'merge'
  /** Delivery: a pull request open toward its destination (openspec factory-delivery). */
  | 'delivery'
  | 'needs_person'
  | 'on_hold'
  | 'done';

/** The board's columns, left to right. */
export const FACTORY_BOARD_COLUMNS: readonly FactoryBoardColumnId[] = [
  'queue',
  'triage',
  'implementing',
  'pr',
  'review',
  'merge',
  'delivery',
  'needs_person',
  'on_hold',
  'done',
];

const COLUMN_OF = {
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
  // The team settles open product decisions with the spec writer (openspec factory-spec-stage).
  needs_spec: 'needs_person',
  waiting_human: 'needs_person',
  failed: 'needs_person',
  no_change: 'needs_person',
  merged: 'done',
  done: 'done',
  stopped: 'done',
  // Put on hold by a person: it asks nothing of anyone until it is released.
  on_hold: 'on_hold',
} satisfies Record<FactoryRunState, FactoryBoardColumnId>;

const COLUMN_BY_STATE: ReadonlyMap<string, FactoryBoardColumnId> = new Map(
  Object.entries(COLUMN_OF),
);

/** The run's column; a state this client does not know goes to a person, never dropped. */
export function factoryBoardColumn(state: string): FactoryBoardColumnId {
  return COLUMN_BY_STATE.get(state) ?? 'needs_person';
}

/** The run's column from its own state: one stopped after a failure waits for a person. */
export function factoryRunColumn(run: Pick<FactoryRun, 'state' | 'reason'>): FactoryBoardColumnId {
  return isFactoryRunStoppedAfterFailure(run) ? 'needs_person' : factoryBoardColumn(run.state);
}

type PlacedRun = Pick<
  FactoryRun,
  'id' | 'factoryId' | 'issueNumber' | 'state' | 'reason' | 'startedAt' | 'triage' | 'lane'
> & {
  /** Sent by the server (`isFactoryRunInDelivery`); absent reads as not in delivery. */
  delivery?: boolean;
  /** The run's project: a lane is named per project. Absent, no lane card holds the run. */
  projectId?: string;
};

/** A lane as the board reads it: the server's delivery stage (openspec factory-delivery, D2). */
export type BoardLane = Pick<FactoryQueueLane, 'projectId' | 'name' | 'delivery'>;

/** The lanes in delivery, by `factoryLaneKey`. */
function lanesInDelivery<L extends BoardLane>(lanes: readonly L[]): ReadonlyMap<string, L> {
  return new Map(
    lanes.flatMap((lane) =>
      lane.delivery === null ? [] : [[factoryLaneKey(lane.projectId, lane.name), lane] as const],
    ),
  );
}

/**
 * The lane in delivery a run waits in: it merged into a lane whose own pull
 * request has not landed yet. A run whose lane is not listed (deleted, older
 * data) is in no lane card, so nothing is hidden by a missing lane.
 */
function deliveringLaneOf<L extends BoardLane>(
  run: PlacedRun,
  lanes: ReadonlyMap<string, L>,
): L | undefined {
  if (run.state !== 'merged' || run.lane === null || !run.projectId) return undefined;
  return lanes.get(factoryLaneKey(run.projectId, run.lane));
}

type ReplaceableRun = Pick<FactoryRun, 'id' | 'factoryId' | 'issueNumber' | 'startedAt'>;

/**
 * Each run a later-sent run of the same issue, in the same factory, replaced,
 * with the newest run of that issue (the server's `replacementOf` decides the
 * same from its own rows before it closes the replaced run's pull request).
 */
export function factoryRunReplacements<R extends ReplaceableRun>(
  runs: readonly R[],
): ReadonlyMap<string, R> {
  const keyOf = (run: R) => `${run.factoryId}#${run.issueNumber}`;
  const newest = new Map<string, R>();
  for (const run of runs) {
    if (run.issueNumber === null) continue;
    const current = newest.get(keyOf(run));
    if (!current || Date.parse(run.startedAt) > Date.parse(current.startedAt)) {
      newest.set(keyOf(run), run);
    }
  }
  const replaced = new Map<string, R>();
  for (const run of runs) {
    if (run.issueNumber === null) continue;
    const latest = newest.get(keyOf(run))!;
    if (Date.parse(run.startedAt) < Date.parse(latest.startedAt)) replaced.set(run.id, latest);
  }
  return replaced;
}

/**
 * Each run's column among the listed runs. A run stopped after a failure still
 * needs fixing, so it waits for a person, not in Done. A run a newer run of
 * its issue replaced (the issue was sent again) asks nothing of anyone: an
 * ended one goes to Done. A run that handed its issue's work to other issues
 * (split, or tracked by existing ones) ended `done`: it is in Done, its parts
 * on the board as runs of their own (it holds none of them back).
 * A run the server marks as in delivery, and a merged run of a lane in
 * delivery, are Delivery (`delivery`): their code has not reached its
 * destination yet.
 */
export function placeFactoryRuns<R extends PlacedRun>(
  runs: readonly R[],
  lanes: readonly BoardLane[] = [],
): Map<string, FactoryBoardColumnId> {
  const superseded = factoryRunReplacements(runs);
  const delivering = lanesInDelivery(lanes);
  const placed = new Map<string, FactoryBoardColumnId>();
  for (const run of runs) {
    // The server says it waits on its pull request, or its lane's (openspec factory-delivery, D8).
    if ((run.delivery && !superseded.has(run.id)) || deliveringLaneOf(run, delivering)) {
      placed.set(run.id, 'delivery');
      continue;
    }
    const column = factoryRunColumn(run);
    const ended = run.state === 'failed' || run.state === 'stopped' || run.state === 'no_change';
    placed.set(run.id, ended && superseded.has(run.id) ? 'done' : column);
  }
  return placed;
}

/** The run's most recent activity: when it ended, was admitted, or was sent. */
export function factoryRunActivityAt(
  run: Pick<FactoryRun, 'completedAt' | 'admittedAt' | 'startedAt'>,
): number {
  return Date.parse(run.completedAt ?? run.admittedAt ?? run.startedAt);
}

/**
 * The queue's order: `queued` (admitted) runs first, they are about to start;
 * then the order the factory takes them in.
 */
function compareFactoryQueueOrder(
  a: Pick<FactoryRun, 'state' | 'queueOrder'>,
  b: Pick<FactoryRun, 'state' | 'queueOrder'>,
): number {
  return (
    Number(a.state === 'requested') - Number(b.state === 'requested') ||
    (a.queueOrder ?? 0) - (b.queueOrder ?? 0)
  );
}

/**
 * The runs of each column, in the column's order: the queue's own, newest
 * activity elsewhere. Done holds every finished run; the column pages them in
 * as it scrolls. Delivery lists the runs in delivery on their own; the
 * merged runs of a lane in delivery are on its card (`factoryLaneDeliveryCards`).
 */
export function layoutFactoryBoard<R extends FactoryRun & { projectId?: string }>(
  runs: readonly R[],
  lanes: readonly BoardLane[] = [],
): Record<FactoryBoardColumnId, R[]> {
  const columns: Record<FactoryBoardColumnId, R[]> = {
    queue: [],
    triage: [],
    implementing: [],
    pr: [],
    review: [],
    merge: [],
    delivery: [],
    needs_person: [],
    on_hold: [],
    done: [],
  };
  const placed = placeFactoryRuns(runs, lanes);
  const delivering = lanesInDelivery(lanes);
  for (const run of runs) {
    // A lane card holds its merged runs; the column lists the runs on their own.
    if (deliveringLaneOf(run, delivering)) continue;
    columns[placed.get(run.id)!].push(run);
  }
  for (const id of FACTORY_BOARD_COLUMNS) {
    columns[id].sort((a, b) => factoryRunActivityAt(b) - factoryRunActivityAt(a));
  }
  columns.queue.sort(compareFactoryQueueOrder);
  return columns;
}

/** One lane card of Delivery: the lane and its merged runs, newest first. */
export interface FactoryLaneDeliveryCard<R, L> {
  lane: L;
  runs: R[];
}

/**
 * The lane cards of Delivery (openspec factory-delivery, D8): one per
 * lane the server marks as in delivery, with the listed runs that merged into
 * it. Lanes whose runs moved most recently come first.
 */
export function factoryLaneDeliveryCards<
  R extends FactoryRun & { projectId?: string },
  L extends BoardLane,
>(runs: readonly R[], lanes: readonly L[]): FactoryLaneDeliveryCard<R, L>[] {
  const delivering = lanesInDelivery(lanes);
  const cards = new Map<L, R[]>([...delivering.values()].map((lane) => [lane, []]));
  for (const run of runs) {
    const lane = deliveringLaneOf(run, delivering);
    if (lane) cards.get(lane)!.push(run);
  }
  const latest = (list: R[]) => Math.max(0, ...list.map(factoryRunActivityAt));
  return [...cards.entries()]
    .map(([lane, list]) => ({
      lane,
      runs: list.toSorted((a, b) => factoryRunActivityAt(b) - factoryRunActivityAt(a)),
    }))
    .sort((a, b) => latest(b.runs) - latest(a.runs));
}
