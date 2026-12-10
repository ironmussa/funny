import type { Plugin } from 'vite';

/**
 * Chunk names for the lazily loaded App (`src/App.tsx`) and the lazy code
 * around it, for one `codeSplitting` group (`vite.config.ts`).
 *
 * Left to automatic chunking, a reload fetched ~235 chunks, most of 0–6 KB:
 * one per combination of lazy chunks sharing a module. Over HTTP/1.1 (six
 * connections per origin) they queued every request behind them.
 *
 * - **App's static graph** always loads together: it goes in one `app` chunk,
 *   plus one `app-with-<pages>` chunk per set of the entry's other lazy pages
 *   (login, mobile, setup…) sharing modules with App, so each page downloads
 *   only what it shares with App.
 * - **Small shared lazy modules** (the badges, stores and hooks the lazy
 *   panels share) go in one `lazy-shared[-<pages>]` chunk per set of pages
 *   that may load them, when every import of theirs is already loaded on
 *   those pages: loading that chunk pulls in no other chunk.
 *
 * Anything else keeps automatic chunking, so lazy code (Monaco, xterm,
 * mermaid…) stays lazy. A module of this plan only imports modules loaded on
 * the same pages or more, so the chunks have no cycle without pulling
 * dependencies into the group (`includeDependenciesRecursively: false`).
 */

/** Transformed source size up to which a lazy module may join `lazy-shared`. */
const LAZY_SHARED_MAX_CODE = 8 * 1024;

interface ModuleGraph {
  getModuleIds(): IterableIterator<string>;
  getModuleInfo(id: string): {
    importedIds: readonly string[];
    dynamicallyImportedIds: readonly string[];
    importers: readonly string[];
    dynamicImporters: readonly string[];
    code: string | null;
  } | null;
}

/** A module id with forward slashes, whatever the platform. */
const normalize = (id: string) => id.replaceAll('\\', '/');

function walk(graph: ModuleGraph, root: string, dynamic: boolean): Set<string> {
  const seen = new Set<string>();
  const stack = [root];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const info = graph.getModuleInfo(id);
    stack.push(...(info?.importedIds ?? []));
    if (dynamic) stack.push(...(info?.dynamicallyImportedIds ?? []));
  }
  return seen;
}

/** A page's short name for a chunk name: `src/components/LoginPage.tsx` → `login`. */
function pageLabel(id: string): string {
  const file = normalize(id).split('/').pop() ?? id;
  return file
    .replace(/\.[^.]+$/, '')
    .replace(/Page$/, '')
    .toLowerCase();
}

interface Page {
  label: string;
  /** Loaded once the page runs: its static graph. */
  loaded: Set<string>;
  /** What the page may load at some point, lazily included. */
  reach: Set<string>;
}

/** A lazy module small and shared enough to join a `lazy-shared` chunk. */
function isLazySharedCandidate(graph: ModuleGraph, id: string): boolean {
  if (id.includes('?') || id.endsWith('.css') || id.startsWith('\0')) return false;
  const info = graph.getModuleInfo(id);
  if (!info || info.dynamicImporters.length > 0 || info.importers.length < 2) return false;
  return (info.code?.length ?? Infinity) <= LAZY_SHARED_MAX_CODE;
}

/** The lazy modules each page may load, small and shared enough to group. */
function lazySharedCandidates(
  graph: ModuleGraph,
  pages: Page[],
  taken: (id: string) => boolean,
): Map<string, Page[]> {
  const lazy = new Map<string, Page[]>();
  for (const id of graph.getModuleIds()) {
    if (taken(id) || !isLazySharedCandidate(graph, id)) continue;
    const ps = pages.filter((p) => p.reach.has(id));
    if (ps.length > 0) lazy.set(id, ps);
  }
  return lazy;
}

/**
 * Every import of a member must be loaded on each page that may load the
 * member, or be a member itself. Drop members until none breaks that.
 */
function dropUnloadableMembers(
  graph: ModuleGraph,
  boot: Set<string>,
  lazy: Map<string, Page[]>,
): void {
  const loadable = (dep: string, ps: Page[]) =>
    boot.has(dep) || lazy.has(dep) || ps.every((p) => p.loaded.has(dep));
  for (let changed = true; changed;) {
    changed = false;
    for (const [id, ps] of lazy) {
      const deps = graph.getModuleInfo(id)?.importedIds ?? [];
      if (deps.every((dep) => loadable(dep, ps))) continue;
      lazy.delete(id);
      changed = true;
    }
  }
}

/**
 * The chunk name of every module the plan captures. `entry` is the module
 * that lazily imports App and its alternatives (`src/main.tsx`).
 */
export function planChunkNames(
  graph: ModuleGraph,
  entry: string,
  app: string,
): Map<string, string> {
  const names = new Map<string, string>();
  const boot = walk(graph, entry, false);
  const pages: Page[] = (graph.getModuleInfo(entry)?.dynamicallyImportedIds ?? []).map((id) => ({
    label: id === app ? 'app' : pageLabel(id),
    loaded: walk(graph, id, false),
    reach: walk(graph, id, true),
  }));
  const appPage = pages.find((p) => p.label === 'app');
  if (!appPage) return names;

  /** The other pages' labels, sorted: the part of a name after `app-with-`. */
  const others = (ps: Page[]) =>
    ps
      .flatMap((p) => (p === appPage ? [] : [p.label]))
      .sort()
      .join('-');

  for (const id of appPage.loaded) {
    if (boot.has(id)) continue;
    const shared = others(pages.filter((p) => p.loaded.has(id)));
    names.set(id, shared ? `app-with-${shared}` : 'app');
  }

  const lazy = lazySharedCandidates(graph, pages, (id) => boot.has(id) || names.has(id));
  dropUnloadableMembers(graph, boot, lazy);
  for (const [id, ps] of lazy) {
    const parts = [ps.includes(appPage) ? 'app' : '', others(ps)].filter(Boolean).join('-');
    names.set(id, parts === 'app' ? 'lazy-shared' : `lazy-shared-${parts}`);
  }
  return names;
}

/** The plugin that plans the names at `buildEnd`, before chunking asks the group. */
/** The plugin and the name function of the `codeSplitting` group. */
export interface AppChunkGroups {
  plugin: Plugin;
  chunkName: (id: string) => string | null;
}

export function appChunkGroups(): AppChunkGroups {
  let names: Map<string, string> | null = null;
  const plugin: Plugin = {
    name: 'funny-app-chunk-groups',
    apply: 'build',
    buildEnd(error) {
      if (error) return;
      const ids = [...this.getModuleIds()];
      const find = (suffix: string) => ids.find((id) => normalize(id).endsWith(suffix));
      const entry = find('/packages/client/src/main.tsx');
      const app = find('/packages/client/src/App.tsx');
      // Benchmark builds have other inputs: leave their chunking alone.
      names = entry && app ? planChunkNames(this, entry, app) : null;
    },
  };
  return { plugin, chunkName: (id) => names?.get(id) ?? null };
}
