/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * Loads `.funny/factory.yaml` from the default branch for one watcher tick
 * (openspec factory-definition-and-measurement, D2). An invalid file blocks
 * new admissions while already-started runs continue on their recorded settings.
 */

import { flowReadsOf, loadFactoryDefinition } from '../flow/index.js';
import { applyFactoryDefinition, type WatchedFactory } from '../settings/index.js';
import {
  defaultResolveRuntime,
  reportBlocked,
  type FactoryWatcherContext,
  type LaunchMode,
} from './factory-watcher-state.js';

async function resolveMode(
  w: FactoryWatcherContext,
  userId: string,
  projectId: string,
): Promise<LaunchMode | null> {
  const runtime = await (w.deps.resolveRuntime ?? defaultResolveRuntime)(userId, projectId);
  if (runtime === 'local') return 'worktree';
  return runtime === 'sandbox' && !w.deps.launchSandbox ? null : runtime;
}

/**
 * Where the factory's threads run, or why they cannot start now. A factory in a
 * sandbox waits (blocked, admitting nothing) while this server cannot start
 * sandbox threads or its sandboxes cannot install the runner: every launch
 * would be refused, and the run would be dropped and admitted again each tick.
 */
export async function resolveTargetMode(
  w: FactoryWatcherContext,
  userId: string,
  projectId: string,
): Promise<{ mode: LaunchMode } | { reason: string }> {
  const mode = await resolveMode(w, userId, projectId);
  const inSandbox = 'Your factory for this project runs in a sandbox, and';
  if (!mode) return { reason: `${inSandbox} this server cannot start sandbox threads.` };
  const unavailable = mode === 'sandbox' ? await w.deps.sandboxUnavailable?.() : null;
  if (unavailable) return { reason: `${inSandbox} sandboxes cannot start now: ${unavailable}` };
  return { mode };
}

export async function resolveTickDefinition(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  repo: string,
): Promise<WatchedFactory | null> {
  const reader = { repo, ownerId: factory.userId, projectId: factory.projectId };
  const loaded = await loadFactoryDefinition(flowReadsOf(w.deps.github, reader));
  if (loaded.isErr()) return factory;
  if (loaded.value.status === 'invalid') {
    await reportBlocked(
      w,
      factory.id,
      `Invalid .funny/factory.yaml: ${loaded.value.errors.join('; ')}`,
    );
    return null;
  }
  const effective = applyFactoryDefinition(factory, loaded.value.definition, loaded.value.commit);
  w.flows.noteFactory(effective);
  return effective;
}
