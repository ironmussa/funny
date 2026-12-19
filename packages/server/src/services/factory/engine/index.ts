/**
 * The public entry of the factory's `engine` module (openspec
 * factory-module-boundaries): the only file code outside the module imports.
 */
export { resolveFactoryHost } from './factory-host.js';
export { liveFindingTools } from './factory-finding-tools.js';
export { liveRunWakeTools } from './factory-run-wakes.js';
export {
  AGENT_RUN_CONTROLS,
  isAgentRunControl,
  type AgentRunControl,
  factoryAgentToolsWith,
  loadThreadRow,
  ownerToolAccess,
  threadHasSteerShare,
  type OwnerToolWords,
  type ToolThread,
} from './factory-agent-tools.js';
export {
  createFactoryApprovalRequestsRepository,
  publicApprovalRequest,
} from './factory-approval-requests.js';
export {
  getLiveFactoryFlowSetupService,
  onFactoryFlowSetupThreadTerminal,
  reconcileFactoryFlowSetups,
} from './factory-flow-setup-live.js';
export { noteOwnerFollowUp } from './factory-follow-ups.js';
export { type FactoryQueueError, createFactoryQueue } from './factory-queue.js';
export {
  type FactoryRunControlError,
  createFactoryRunControl,
  onFactoryThreadTerminal,
} from './factory-run-control.js';
export {
  type FactoryRunOffers,
  withRunOffersAndWaits,
  withRunsOffersAndWaits,
} from './factory-run-offers.js';
export { factorySandboxLauncher } from './factory-sandbox-launch.js';
export { type KeptWorktree } from './factory-thread-requests.js';
export {
  startFactoryWatcher,
  processFactoryEngine,
  rescheduleFactory,
  stopFactoryWatcher,
} from './factory-watcher.js';
