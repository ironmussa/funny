/**
 * What a member's "Sync with base" on a lane of their issue factory did
 * (openspec factory-lanes, D4): the server looks at the lane's base at once
 * (`checkLaneNow`), so the answer says what it found.
 */
export interface FactoryLaneSyncResult {
  /**
   * - `retried`: a sync that needed a person runs again;
   * - `up-to-date`: the lane already contains its base's head (its last sync is now);
   * - `started`: the base has commits the lane lacks, and the sync started;
   * - `behind`: the base has commits the lane lacks, but the factory is paused;
   * - `in-flight`: a sync is under way already;
   * - `requested`: GitHub could not be read now; the factory looks on its next pass.
   */
  outcome: 'retried' | 'up-to-date' | 'started' | 'behind' | 'in-flight' | 'requested';
  /** The branch the lane was compared with (`up-to-date`, `started`, `behind`). */
  base?: string;
}
