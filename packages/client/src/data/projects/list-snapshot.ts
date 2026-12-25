import type { Project } from '@funny/shared';

import { compareProjects, type ProjectsData } from './store';

/**
 * The session's projects, sorted and by id, behind one subscription to the
 * collection.
 *
 * Dozens of components read the list, every message card among them. A live
 * query for each was compiled and sorted again whenever a view came back.
 */
interface ProjectsSnapshot {
  /** Every project, in list order. */
  list: Project[];
  byId: ReadonlyMap<string, Project>;
}

interface ProjectsSource {
  /** A new snapshot after every change, the same one in between. */
  read(): ProjectsSnapshot;
  subscribe(listener: () => void): () => void;
}

const sources = new WeakMap<ProjectsData, ProjectsSource>();

export function projectsSource(data: ProjectsData): ProjectsSource {
  const existing = sources.get(data);
  if (existing) return existing;

  let snapshot: ProjectsSnapshot | null = null;
  const listeners = new Set<() => void>();
  // Lives as long as the collection; the layer's dispose() cleans both up.
  data.collection.subscribeChanges(
    () => {
      snapshot = null;
      for (const listener of listeners) listener();
    },
    { includeInitialState: true },
  );

  const source: ProjectsSource = {
    read() {
      if (!snapshot) {
        const rows = [...data.collection.keys()].flatMap((id) => data.read(id) ?? []);
        const list = rows.sort(compareProjects(data));
        snapshot = { list, byId: new Map(list.map((project) => [project.id, project])) };
      }
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  sources.set(data, source);
  return source;
}
