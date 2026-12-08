/**
 * Shared DB-agnostic repositories.
 *
 * Each repository is created via a factory function that accepts
 * database dependencies (db, schema, dbAll/dbGet/dbRun) via injection.
 */

export {
  createMessageRepository,
  type CopiedMessage,
  type CopyThreadPrefixInput,
  type CopyThreadPrefixResult,
  type MessageRepositoryDeps,
  type ThreadWindowOptions,
  type ThreadWithMessagesOptions,
  type ToolCallReadOptions,
  type ToolCallRow,
} from './message-repository.js';
export {
  createPendingPermissionRepository,
  type PendingPermissionRepositoryDeps,
  type CreatePendingPermissionRequest,
} from './pending-permission-repository.js';
export { createToolCallRepository, type ToolCallRepositoryDeps } from './tool-call-repository.js';
export { createThreadRepository, type ThreadRepositoryDeps } from './thread-repository.js';
export { threadListColumns, type ThreadListRow } from './thread-list-columns.js';
export { createCommentRepository, type CommentRepositoryDeps } from './comment-repository.js';
export {
  createThreadShareRepository,
  type ShareLevel,
  type ThreadShareRepositoryDeps,
} from './thread-share-repository.js';
export {
  createGrantRepository,
  type GrantRepositoryDeps,
  type GrantRepository,
  type ResourceGrant,
} from './grant-repository.js';
export { createStageHistoryRepository, type StageHistoryDeps } from './stage-history.js';
export { createDesignRepository, type DesignRepositoryDeps } from './design-repository.js';
export {
  createWatcherRepository,
  type WatcherRepositoryDeps,
  type WatcherRepository,
  type WatcherRow,
  type WatcherPatch,
} from './watcher-repository.js';
export {
  createJobRepository,
  type JobRepositoryDeps,
  type JobRepository,
  type JobRow,
  type JobPatch,
} from './job-repository.js';
export type { RepoDeps } from './deps.js';
export {
  createActivityRepository,
  ACTIVITY_CAP_PER_USER,
  type ActivityRepositoryDeps,
  type ActivityRepository,
  type ActivityPatch,
  type ActivityInsert,
} from './activity-repository.js';
export {
  createFactoryFlowSetupRepository,
  type FactoryFlowSetupRepositoryDeps,
  type FactoryFlowSetupRepository,
  type FactoryFlowSetupRow,
  type FactoryFlowSetupInsert,
  type FactoryFlowSetupPatch,
  type FactoryFlowSetupTransitionExpect,
} from './factory-flow-setup-repository.js';
