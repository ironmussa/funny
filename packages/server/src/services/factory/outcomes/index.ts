/**
 * The public entry of the factory's `outcomes` module (openspec
 * factory-definition-and-measurement, D1 & D8; factory-outcomes-over-time).
 */
export { summarizeOutcomes, type OutcomeRun } from './summarize-outcomes.js';
export { summarizeSeries } from './summarize-series.js';
export { readFactoryOutcomes, readFactoryOutcomeSeries } from './read-outcomes.js';
