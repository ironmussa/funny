/**
 * The public entry of the factory's `runs` module (openspec
 * factory-module-boundaries): the only file code outside the module imports.
 */
export {
  type FactoryRunStage,
  type FactoryRunState,
  type FactoryRunView,
  HIGH_RISK_HOLD,
  IN_FLIGHT_STATES,
  NO_FREE_SLOT,
  REOPENED_STEP,
  type RegressionProofRecord,
  type UpdateRunInput,
  awaitsPullRequest,
  createFactoryRunsRepository,
  factoryRunBranch,
  factoryRunLabel,
  parseStoredInputs,
  threadsOf,
  withReviewVerdict,
} from './factory-runs.js';
export { RETRYABLE_STATES, TERMINAL_STATES } from './factory-runs-model.js';
export { finishRoleThreadStage } from './factory-thread-stage.js';
export type { FactoryRunScope, FactoryThreadMode, IssueRunScope } from './factory-run-scope.js';
export type { FactoryRunControlError, KeptWorktree } from './factory-run-control-error.js';
export {
  createPrCommentsRepository,
  MAX_PR_COMMENT_TRIAGES,
  PR_COMMENT_UNHANDLED,
  type NewPrComment,
  type PrCommentDecision,
  type PrCommentRecord,
  type PrCommentsRepository,
} from './factory-pr-comments.js';
