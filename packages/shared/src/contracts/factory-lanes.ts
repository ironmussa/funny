/**
 * The lanes of a member's issue factory (openspec factory-lanes): their rows,
 * as the factory view lists them, and what the lane actions answer. Its own
 * subpath, re-exported by `factory.ts`.
 */
export type FactoryLaneState = 'active' | 'finished';

export type FactoryLaneFinishState = 'idle' | 'resolving' | 'needs_human';

export type FactoryLaneSyncState = 'idle' | 'merging' | 'resolving' | 'checking' | 'needs_human';

/** One lane of a member's issue factory (openspec factory-lanes). */
export interface FactoryLane {
  id: string;
  name: string;
  /** The label an issue carries to select this lane (`<laneLabelPrefix><name>`). */
  label: string;
  branch: string;
  /** The branch the lane starts from and syncs with; null: the factory's "merge into" branch. */
  baseBranch: string | null;
  /** The branch "Finish lane" merges it into; null: the factory's "Finish into" setting. */
  finishBranch: string | null;
  state: FactoryLaneState;
  /** Runs admitted to this lane that have not ended (`#12` or `run-xxxx`). */
  openRuns: string[];
  /** Why the repository's workflows may not run for the lane's branch, or null. */
  ciWarning: string | null;
  createdAt: string;
  syncState: FactoryLaneSyncState;
  syncPrNumber: number | null;
  syncPrUrl: string | null;
  syncThreadId: string | null;
  syncAttempts: number;
  syncStartedAt: string | null;
  syncError: string | null;
  lastSyncedBaseSha: string | null;
  /** When the lane was last found to contain its base's head (ISO), or null: never yet. */
  lastSyncedAt: string | null;
  finishPrNumber: number | null;
  finishPrUrl: string | null;
  /**
   * Building the finish pull request when "Finish into" lacks the lane's base:
   * `resolving` (the factory's agent settles picks that conflict) or
   * `needs_human` (`finishError` says why); `idle` otherwise.
   */
  finishState: FactoryLaneFinishState;
  finishThreadId: string | null;
  finishError: string | null;
  /**
   * The thread of the agent analysing the open finish pull request (it writes
   * the Summary and the Merge Danger), while it runs; null otherwise.
   */
  finishAnalysisThreadId: string | null;
  /**
   * The other lanes whose branch conflicts with this one's, and the paths
   * (openspec factory-lanes D7); null until the daily check has run.
   */
  conflicts: FactoryLaneConflict[] | null;
  conflictsCheckedAt: string | null;
  /** Why the last check could not run (an old git on the runner), or null. */
  conflictsNote: string | null;
}

/**
 * A lane as the factory view's lane filter shows it (openspec factory-lanes,
 * D10): every lane of the caller's factories, with or without loaded runs.
 */
export type FactoryQueueLane = Pick<
  FactoryLane,
  | 'name'
  | 'label'
  | 'branch'
  | 'baseBranch'
  | 'finishBranch'
  | 'state'
  | 'ciWarning'
  | 'syncState'
  | 'syncPrNumber'
  | 'syncPrUrl'
  | 'syncThreadId'
  | 'syncAttempts'
  | 'syncError'
  | 'lastSyncedAt'
  | 'finishPrNumber'
  | 'finishPrUrl'
  | 'finishState'
  | 'finishThreadId'
  | 'finishError'
  | 'finishAnalysisThreadId'
  | 'conflicts'
  | 'conflictsNote'
> & {
  projectId: string;
  /** Runs admitted to the lane that have not ended. */
  openRunCount: number;
  /** Runs of the lane that merged into its branch. */
  mergedRunCount: number;
  /** The lane's branch on GitHub, or `null` when the repository is not known. */
  branchUrl: string | null;
  /**
   * The repository on GitHub (`https://github.com/<owner>/<repo>`), or `null`
   * when it is not known: the base and finish branches link from it.
   */
  repoUrl: string | null;
  /**
   * The branch the lane syncs with: its own base, else the factory's "merge
   * into" branch, else the repository's default branch; null when GitHub
   * could not be read.
   */
  resolvedBaseBranch: string | null;
  /**
   * The branch "Finish lane" merges it into: its own, else the factory's
   * "Finish into" setting, else its resolved base.
   */
  resolvedFinishBranch: string | null;
  /**
   * The lane's work is done and it has no final pull request yet: it is
   * active, its sync is at rest, none of its runs is still open and at least
   * one merged into it. "Finish lane" opens the pull request a person merges.
   */
  readyToFinish: boolean;
  /**
   * Its open finish pull request was built after the last run merged into the
   * lane: "Update pull request" would change nothing, so it is not offered.
   */
  finishUpToDate: boolean;
  /**
   * Where the lane stands in delivering its runs to "Finish into"
   * (`laneDeliveryStage`, openspec factory-delivery D2), or null when it has
   * nothing to deliver. Decided by the server; the board places by it.
   */
  delivery: FactoryLaneDeliveryStage | null;
  /** The review decision on its open finish pull request, as the watcher last read it; null before. */
  finishReview: FactoryPrReviewState | null;
  /**
   * Comments on its finish pull request the factory has not acted on yet
   * (recorded, or being triaged), and the follow-up issues opened for the
   * changes they asked for that are not in the pull request yet.
   */
  finishComments: { waiting: number; followUps: number[] };
};

/**
 * Where a lane stands in delivering its merged runs (openspec factory-delivery):
 * - `collecting`: runs merged into it, no finish pull request yet;
 * - `building`: the finish pull request is being built (an agent settles picks);
 * - `needs_person`: building it failed and waits for a person;
 * - `open`: its finish pull request is open;
 * - `changes_requested`: a review of that pull request asks for changes.
 */
export type FactoryLaneDeliveryStage =
  | 'collecting'
  | 'building'
  | 'needs_person'
  | 'open'
  | 'changes_requested';

/** The review decision of a pull request, as the factory reads it. */
export type FactoryPrReviewState = 'none' | 'approved' | 'changes_requested';

/** What `laneDeliveryStage` reads of a lane. */
export interface FactoryLaneDeliveryInput {
  state: FactoryLaneState;
  finishPrNumber: number | null;
  finishState: FactoryLaneFinishState;
  /** The review decision of its open finish pull request, when the server read one. */
  finishReview?: FactoryPrReviewState | null;
  /** Runs of the lane that merged into its branch. */
  mergedRunCount: number;
}

/**
 * Where a lane stands in delivering its runs, from its stored columns, or
 * null: a finished lane delivered them, and an active lane with no merged run
 * and no finish pull request has nothing to deliver. Pure.
 */
export function laneDeliveryStage(lane: FactoryLaneDeliveryInput): FactoryLaneDeliveryStage | null {
  if (lane.state !== 'active') return null;
  if (lane.finishState === 'resolving') return 'building';
  if (lane.finishState === 'needs_human') return 'needs_person';
  if (lane.finishPrNumber !== null) {
    return lane.finishReview === 'changes_requested' ? 'changes_requested' : 'open';
  }
  return lane.mergedRunCount > 0 ? 'collecting' : null;
}

/** Another lane this one's merge conflicts with, and where. */
export interface FactoryLaneConflict {
  lane: string;
  paths: string[];
}

/**
 * What "Finish lane" did: the pull request opened (`prNumber`), or, when a
 * lane commit picked onto a "Finish into" that lacks the lane's base
 * conflicts, the factory's agent settles it (`resolving`, `conflict` names the
 * commit) and the pull request opens once it is done.
 */
export interface FactoryLaneFinishResult {
  lane: string;
  branch: string;
  /** The branch the pull request merges into. */
  base: string;
  prNumber: number | null;
  prUrl: string | null;
  resolving: boolean;
  /** The commit whose pick conflicted (`<sha> <title>`), when `resolving`. */
  conflict?: string;
}

export * from './factory-lane-sync.js';
