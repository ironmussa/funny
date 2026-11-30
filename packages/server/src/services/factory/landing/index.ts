/**
 * The public entry of the factory's `landing` module (openspec
 * factory-module-boundaries): the only file code outside the module imports.
 */
export { createBatchLeader } from './factory-batch-leader.js';
export { type FactoryBatchesRepository } from './factory-batches.js';
export { createFactoryBatchesRepository } from './store/factory-batches-store.js';
export {
  mergeGate,
  proofCheck,
  reviewCheck,
  riskCheck,
  REVIEW_FAILED_HOLD,
  type MergeGateAnswer,
  type MergeGateInput,
} from './factory-merge-gate.js';
export { createMergeLane } from './factory-merge-lane.js';
export {
  type BatchOutcome,
  type BatchStats,
  type MemberHold,
  type MemberVerdict,
  type QueueMember,
  createMergeQueue,
} from './factory-merge-queue.js';
