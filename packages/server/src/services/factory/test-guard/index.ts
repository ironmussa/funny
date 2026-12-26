/**
 * The public entry of the factory's `test-guard` module (openspec
 * factory-module-boundaries): the only file code outside the module imports.
 */
export { type ProofPlan, proofPlanOf } from './factory-change-kind.js';
export { UNREADABLE_RISK_KEY, classifyRisk } from './factory-risk.js';
export {
  type TestWeakeningFinding,
  checkTestWeakening,
  testWeakeningReport,
} from './factory-test-weakening.js';
