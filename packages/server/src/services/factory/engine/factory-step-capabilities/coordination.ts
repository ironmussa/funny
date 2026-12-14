/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: port
 * @domain layer: application
 *
 * The coordination capability (openspec factory-step-capabilities, D2): what
 * a run shares with the factory's other runs: their paths, the review slots,
 * the merge queue, stacking on a blocker, early integration and the spec stage.
 */

import type { FactoryStackedOn, FactoryTriage } from '@funny/shared/contracts/factory';

import type { BusyPaths, SpecAgent } from '../../roles/index.js';
import type { EarlyIntegration } from '../factory-early-integration.js';
import type { FactoryQueuePort } from '../factory-queue-port.js';
import type { BlockerState } from '../factory-stacking.js';

/** The other runs' paths, as triage reads them. */
export interface RunPaths {
  /** The likely paths of the factory's other runs in progress; null: triage checks no paths. */
  busy: (() => Promise<BusyPaths[]>) | null;
  /** Globs whose files never make runs wait for each other (the factory's `overlapIgnoredPaths`). */
  ignored: readonly string[];
  /** The paths changed by the factory's runs merged into this run's base after `at`. */
  mergedSince(at: string): Promise<string[]>;
  /** Leave the slot and wait behind `blockers`, storing `triage`; null: triage holds no run. */
  hold: ((blockers: number[], triage: FactoryTriage) => Promise<boolean>) | null;
  /** Run `work` alone among the factory's runs. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
}

/** The run this one is stacked on. */
export interface RunStacking {
  stackedOn: FactoryStackedOn | null;
  /** Where the blocker stands; null: not readable on this host. */
  blockerState: (() => Promise<BlockerState>) | null;
}

/** The run's Spec stage, as triage and the `spec` step reach it (openspec factory-spec-node). */
export interface RunSpecStage {
  /** Whether the run's flow has a `spec` step: only then may triage answer `needs_spec`. */
  enabled: boolean;
  /** Start the spec writer of a run the `spec` step parked, with the agent it resolved. */
  start(agent: SpecAgent): Promise<void>;
}

/** The run among the factory's other runs. */
export interface RunCoordination {
  paths: RunPaths;
  /** The URLs of the factory's other open pull requests. */
  otherPullRequests(): Promise<string[]>;
  /** Take one of the factory's review slots; resolves with its release. */
  reviewSlot(holder: string, signal: AbortSignal): Promise<() => void>;
  /** The merge queue; null: every merge takes the serial path. */
  queue: FactoryQueuePort | null;
  stacking: RunStacking;
  /** Hand the run's early integration to the watcher, to ask when the base moves. */
  registerEarly(early: EarlyIntegration): void;
  /** The pull request's size in changed lines, once read: the merge queue's order. */
  onChangeSize(lines: number): void;
  spec: RunSpecStage;
}
