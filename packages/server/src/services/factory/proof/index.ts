/**
 * The public entry of the factory's `proof` module (openspec
 * factory-module-boundaries): the only file code outside the module imports.
 */
export {
  type FactoryProofDeps,
  PROOF_POLL_MS,
  type ProofResultBody,
  type ProofRun,
  proofAllowsMerge,
  proofCheckOf,
  proofRecordOf,
  proveOnRunner,
  regressionTestRequired,
  withRefusal,
} from './factory-proof-runner.js';
export { isProofReason, proofNotRepeated, withProofChoices } from './factory-proof-stop.js';
