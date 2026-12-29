/**
 * The public entry of the factory's `roles` module (openspec
 * factory-module-boundaries): the only file code outside the module imports.
 * The engine runs the roles; since openspec factory-role-runner the roles
 * import nothing of the engine, so it reaches them here like any other module.
 */
export {
  createFactoryIncidentsRepository,
  publicIncident,
  type FactoryIncidentsRepository,
} from './factory-incidents.js';
export { reportFlakyTests } from './factory-flaky-tests.js';
export {
  createFactoryReviewer,
  reviewComment,
  reviewHeadline,
  type FactoryReviewerDeps,
  type IntegrationScope,
} from './factory-review.js';
export { createFactorySentinel, type SentinelDeps } from './factory-sentinel.js';
export {
  onFactorySpecTurn,
  setFactorySpecHost,
  specMarkdown,
  startSpecWriter,
  type FactorySpecHost,
  type SpecTarget,
} from './factory-spec.js';
export { createSpecControls, releaseSpecOf } from './factory-spec-control.js';
export { createFactorySpecStep, type SpecAgent } from './factory-spec-step.js';
export {
  allAwaitApproval,
  announceSplit,
  busyPathsOf,
  createFactoryTriage,
  isSplitPart,
  issueChangedSince,
  openSplitParts,
  type BusyPaths,
  type FactorySplitDeps,
  type SplitWork,
} from './factory-triage.js';
export { overlappingIssues } from './factory-path-overlap.js';
export { type PrCommentDeps } from './factory-pr-comments.js';
export { createPrCommentWatch } from './factory-pr-comment-watch.js';
export {
  createLaneCommentWatch,
  type LaneCommentDeps,
  type LaneFollowUpActivity,
} from './factory-lane-pr-comments.js';
