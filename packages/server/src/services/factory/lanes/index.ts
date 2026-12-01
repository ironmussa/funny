/**
 * The public entry of the factory's `lanes` module (openspec
 * factory-module-boundaries): the only file code outside the module imports.
 */
export { checkLaneConflicts } from './factory-lane-conflicts.js';
export {
  LANE_SYNC_TRANSITIONS,
  type LaneSyncDeps,
  checkLaneNow,
  createLaneSync,
  syncActivityInput,
} from './factory-lane-sync.js';
export {
  type FactoryLaneView,
  type FactoryLanesRepository,
  createFactoryLanesRepository,
  resolveLane,
} from './factory-lanes.js';
export {
  buildFinishBranch,
  type CarriedCommits,
  createLaneFinishing,
  handFinishToAgent,
  laneFinishBranch,
  openFinishPullRequest,
} from './factory-lane-finishing.js';
export {
  type LaneFinishAnalysis,
  type LaneFinishAnalyst,
  createLaneFinishReport,
  laneFinishAnalysisSchema,
} from './factory-lane-finish-report.js';
