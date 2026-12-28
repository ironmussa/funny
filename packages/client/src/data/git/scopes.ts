import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';

/**
 * What the mounted views show, which is all that is ever asked for by itself.
 * A project can hold thousands of threads while the sidebar shows a handful:
 * the project's request names just the union of the threads its views
 * registered. A view that needs every thread (All threads, a board filtered by
 * git state) registers 'all'. Views register by reading (`hooks.ts`).
 */
export type GitStatusScope = Record<string, string[] | 'all'>;
const scopeByConsumer = new Map<string, GitStatusScope>();

/** Register (or replace) the threads a mounted view needs status for. */
export function setGitStatusScope(consumerId: string, scope: GitStatusScope): void {
  scopeByConsumer.set(consumerId, scope);
}

export function clearGitStatusScope(consumerId: string): void {
  scopeByConsumer.delete(consumerId);
}

/**
 * What to fetch for `projectId`: the sorted thread IDs mounted views show,
 * `'all'` when one of them needs the whole project, or `null` when no view
 * shows any of its threads.
 */
export function resolveThreadScope(projectId: string): string[] | 'all' | null {
  for (const scope of scopeByConsumer.values()) if (scope[projectId] === 'all') return 'all';
  const ids = registeredThreadIds(projectId);
  return ids.length > 0 ? ids : null;
}

/** The threads views named one by one, sorted; `'all'` names none. */
export function registeredThreadIds(projectId: string): string[] {
  const ids = new Set<string>();
  for (const scope of scopeByConsumer.values()) {
    const entry = scope[projectId];
    if (entry && entry !== 'all') for (const id of entry) ids.add(id);
  }
  return [...ids].sort();
}

/** The projects some mounted view registered threads (or 'all') of. */
export function scopedProjectIds(): string[] {
  const projects = new Set<string>();
  for (const scope of scopeByConsumer.values()) {
    for (const projectId of Object.keys(scope)) projects.add(projectId);
  }
  return [...projects].sort();
}

/** Whether a request made for `scope` answers about the thread. */
export function scopeCovers(scope: string[] | 'all' | null, threadId: string): boolean {
  return scope === 'all' || !!scope?.includes(threadId);
}

/** True when `next` asks for threads the previous fetch (`prev`) did not cover. */
export function scopeWidened(prev: string | undefined, next: string): boolean {
  if (prev === undefined) return true;
  if (prev === '') return false; // previous fetch covered the whole project
  if (next === '') return true;
  const covered = new Set(prev.split(','));
  return next.split(',').some((id) => !covered.has(id));
}

/** The projects whose own folder a mounted view shows, with how many show it. */
const rootReaders = new WeakMap<DataLayer, Map<string, number>>();

/** Count a view of a project's own folder while it is mounted; returns the undo. */
export function declareProjectRoot(projectId: string, layer: DataLayer): () => void {
  const readers = rootReaders.get(layer) ?? new Map<string, number>();
  rootReaders.set(layer, readers);
  readers.set(projectId, (readers.get(projectId) ?? 0) + 1);
  return () => void readers.set(projectId, (readers.get(projectId) ?? 1) - 1);
}

export function isProjectRootShown(projectId: string, layer: DataLayer = getDataLayer()): boolean {
  return (rootReaders.get(layer)?.get(projectId) ?? 0) > 0;
}

/** @internal Forget registered scopes (tests). */
export function resetGitStatusScopes(): void {
  scopeByConsumer.clear();
}
