/**
 * The public entry of the factory's `flow-setup` module (openspec
 * factory-module-boundaries): the only file code outside the module imports.
 */
export {
  type FactoryFlowSetupService,
  type FlowSetupError,
  type FlowSetupRepoReader,
  createFactoryFlowSetupService,
} from './factory-flow-setup.js';
export {
  type FactoryFlowSetupRunnerClient,
  createFactoryFlowSetupRunnerClient,
} from './factory-flow-setup-runner.js';
export {
  type StoredSetupFacts,
  parseSetupColumn,
  storedFactsSchema,
  storedPromptFilesSchema,
  storedVerdictsSchema,
} from './factory-flow-setup-schemas.js';
