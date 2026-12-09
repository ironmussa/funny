/**
 * `goToThread` — the single entry point for navigating to a thread from the UI.
 *
 * Consolidates the project-expansion + hydration + navigation dance that was
 * previously duplicated across ThreadList, RunningThreads, RecentThreads, and
 * the inbox. UI callers MUST use this (or `<Link to={buildThreadPath(thread)} />`)
 * instead of calling `selectThread()` and `navigate()` separately.
 *
 * Why a facade: navigation IS selection. Today selection is still a store
 * pointer (`selectedThreadId`) hydrated by `selectThread`, so the facade kicks
 * that hydration internally — but it does so in ONE place. The route-driven
 * migration (see `docs/rfc/route-driven-threads.md`) later swaps the internal
 * `selectThread` for the route boundary's `ensureLoaded` and derives selection
 * from `useParams()`; callers of `goToThread` stay unchanged across that move.
 *
 * Opening a conversation is independent of Git: callers must not gate
 * navigation on branch checkout or working-directory availability.
 *
 * @internal `selectThread` is the legacy hydrator. Do not call it from
 * components; go through `goToThread`.
 */

import type { NavigateFunction } from 'react-router-dom';

import { showThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { isScratch } from '@/lib/thread-variant';
import { useProjectStore } from '@/stores/project-store';
import { useThreadStore } from '@/stores/thread-store';

import { buildThreadDetailPath, type ThreadRouteTarget } from './thread-paths';

export interface GoToThreadOptions {
  /** Replace the current history entry instead of pushing a new one. */
  replace?: boolean;
  /**
   * Skip the hydration kick (the caller already prefetched / selected this
   * thread). Navigation still happens.
   */
  skipSelect?: boolean;
  /** Changes the thread's path before navigating (a left view keeps itself beside the thread). */
  mapPath?: (path: string) => string;
}

/**
 * Open a thread in the grid view, expanding/selecting its project. With
 * `mapPath` (a board view showing the thread beside itself) it navigates to the
 * thread's detail route instead and kicks hydration so the fetch overlaps
 * route-sync. The single thread view is never a destination of its own.
 */
export function goToThread(
  navigate: NavigateFunction,
  thread: ThreadRouteTarget,
  opts: GoToThreadOptions = {},
): void {
  const scratch = isScratch(thread);

  // Expand + select the owning project so the sidebar row is mounted and the
  // auto-scroll effect fires once with project + thread in the same batch.
  // Without the eager selectProject, the scroll effect runs first for the
  // project change (jump to header) and again later when route-sync resolves
  // the thread fetch — the visible "jump to project, then jump to thread".
  if (!scratch && thread.projectId) {
    const projectStore = useProjectStore.getState();
    if (!projectStore.expandedProjects.has(thread.projectId)) {
      projectStore.toggleProject(thread.projectId);
    }
    if (projectStore.selectedProjectId !== thread.projectId) {
      projectStore.selectProject(thread.projectId);
    }
  }

  if (!opts.mapPath) {
    // The grid loads its own columns: no `selectThread`, as the thread list in the grid.
    showThreadInGrid(thread.id, (path) =>
      opts.replace ? navigate(path, { replace: true }) : navigate(path),
    );
    return;
  }

  // Kick hydration before navigate so the network fetch overlaps route-sync
  // instead of waiting for useThreadProjectSync's effect. `selectThread`
  // updates `selectedThreadId` urgently and defers the heavy chat mount.
  if (!opts.skipSelect) {
    const store = useThreadStore.getState();
    if (store.selectedThreadId !== thread.id || store.activeThread?.id !== thread.id) {
      void store.selectThread(thread.id);
    }
  }

  // Keep the bare `navigate(path)` form when not replacing so the call is
  // identical to the pre-facade call sites (no behavior drift).
  const target = opts.mapPath(buildThreadDetailPath(thread));
  if (opts.replace) {
    navigate(target, { replace: true });
  } else {
    navigate(target);
  }
}

export type { ThreadRouteTarget };
