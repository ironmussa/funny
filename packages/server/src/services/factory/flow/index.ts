/**
 * The public entry of the factory's `flow` module (openspec
 * factory-module-boundaries): the only file code outside the module imports.
 */
export {
  BUILT_IN_FACTORY_FLOWS,
  type FactoryFlow,
  type FactoryFlowContext,
  type FactoryFlowError,
  type LoadFactoryFlowDeps,
  flowReadsOf,
  isMergeLane,
  MERGE_LANE_PREFIX,
  listFactoryFlows,
  loadFactoryFlow,
  readFactoryFlowDefinition,
} from './factory-flow.js';
export {
  loadFactoryDefinition,
  type LoadedFactoryDefinition,
} from './factory-definition-loader.js';
export {
  FACTORY_FLOW_INPUTS,
  flowStageOptions,
  formatFactoryFlowProblems,
  summarizeFactoryFlow,
  validateFlowForIssuelessRun,
} from './factory-flow-validation.js';
export {
  type ProjectAgentDefaults,
  type ResolvedAgent,
  type ResolvedStageAgent,
  type ResolvedStepOptions,
  type StageAgentProblem,
  type AgentChoiceLevel,
  type StepOverrides,
  resolveStageAgent,
  resolveStepOptions,
  stageAgentProblems,
  stageAgentViews,
} from './factory-step-options.js';
