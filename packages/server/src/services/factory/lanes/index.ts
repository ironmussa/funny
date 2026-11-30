/**
 * The public entry of the factory's `lanes` module (openspec
 * factory-module-boundaries): the only file code outside the module imports.
 */
export { checkLaneConflicts } from './factory-lane-conflicts.js';
export {
  LANE_SYNC_TRANSITIONS,
  type LaneSyncCheck,
  type LaneSyncCheckDeps,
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
