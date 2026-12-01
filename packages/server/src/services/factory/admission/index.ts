/**
 * The public entry of the factory's `admission` module (openspec
 * factory-admission-decision): which queued run starts, and why each other
 * one waits. Pure: no database, no GitHub, no runner.
 */
export {
  admissionPass,
  decideQueuedRun,
  mergeInKey,
  NO_ADMISSION_FACTS,
  planAdmissionRound,
  proofNotConfigured,
  type AdmissionBase,
  type AdmissionFacts,
  type AdmissionNeed,
  type AdmissionPass,
  type AdmissionRound,
  type QueuedRunVerdict,
} from './factory-admission.js';
export {
  delegatedWork,
  dependenciesOf,
  pathsHeld,
  stackTarget,
} from './factory-admission-holds.js';
export {
  inCycle,
  sameWaitReason,
  unfinishedBlockers,
  waitReasonFor,
  type BlockerInput,
  type LatestRunState,
} from './factory-dependencies.js';
export {
  labelledQueueChanges,
  labelledRunsOutOfAutomaticMode,
  MAX_ATTEMPTS,
  mayQueueAgain,
  takesLabelledIssues,
  type LabelledQueueChanges,
} from './factory-labelled-queue.js';
