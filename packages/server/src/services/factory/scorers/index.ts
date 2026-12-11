/**
 * The public entry of the factory's `scorers` module (openspec
 * factory-definition-and-measurement, D5 & D8).
 */
export {
  findDuplicateScorerNames,
  gradeScorerAnswer,
  parseScorerMarkdown,
} from './parse-scorer.js';
export { planScorerSweep, shouldSampleRun } from './sampling.js';
export { createFactoryScoresRepository } from './factory-scores-store.js';
