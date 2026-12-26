/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * What the watcher measures of a factory on each tick (openspec
 * factory-outcomes-over-time): what its merges became (merge durability) and
 * the scores of its finished runs, then the wakes of the threads that follow
 * its runs. None acts on a run, and no gate reads what they record.
 */

import type { WatchedFactory } from '../settings/index.js';
import { sweepMergeDurabilityOf } from './factory-durability-sweep.js';
import { wakeSubscribedThreadsOf } from './factory-run-wakes.js';
import { sweepScoresOf } from './factory-scorer-sweep.js';
import type { TickReads } from './factory-watcher-reads.js';
import type { FactoryWatcherContext, LaunchMode } from './factory-watcher-state.js';
import { enterTickPhase } from './factory-watcher-tick.js';

export async function measureFactory(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  reads: TickReads,
  mode: LaunchMode,
  paused: boolean,
): Promise<void> {
  await sweepMergeDurabilityOf(w, factory, reads.reader.repo);
  enterTickPhase(w, factory.id, 'scoring');
  await sweepScoresOf(w, factory, reads, mode, paused);
  // Threads that follow this factory's runs (openspec project-orchestrator-tools, D7).
  enterTickPhase(w, factory.id, 'run wakes');
  await wakeSubscribedThreadsOf(w, factory.id);
}
