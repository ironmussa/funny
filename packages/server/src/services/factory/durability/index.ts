/**
 * The public entry of the factory's `durability` module (openspec
 * factory-outcomes-over-time, D5): what a merged run's change became in the 14
 * days after its merge. No gate imports it.
 */
export { durabilityFiguresOf, signalOf, type MergeReadings } from './merge-durability.js';
export {
  createMergeChecksStore,
  mergeCheckView,
  type MergeCheckRow,
  type MergeChecksStore,
} from './merge-checks-store.js';
