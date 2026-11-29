/**
 * The public entry of the factory's `landing` module (openspec
 * factory-module-boundaries): the only file code outside the module imports.
 */
export { createBatchLeader } from './factory-batch-leader.js';
export { type FactoryBatchesRepository } from './factory-batches.js';
export { createFactoryBatchesRepository } from './store/factory-batches-store.js';
export { createMergeLane } from './factory-merge-lane.js';
export {
  type BatchOutcome,
  type BatchStats,
  type MemberVerdict,
  type QueueMember,
  createMergeQueue,
} from './factory-merge-queue.js';
