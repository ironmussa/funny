import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';

/**
 * GitHub avatar per commit SHA, per project, for the session. A commit's author
 * never changes, so what one git context learned stays valid for every other
 * context of the project: switching threads reads it without asking again.
 *
 * Besides the avatars, each project keeps which commits GitHub already answered
 * about (`covered`, with or without an avatar) and which anchors GitHub had no
 * history for (`absent`, e.g. an unpushed commit), so the loader asks about a
 * commit once.
 */

/** The one empty map, so a project with no avatars keeps its reference. */
const NO_AVATARS: ReadonlyMap<string, string> = new Map();

export interface CommitAvatarsOptions {
  /** Commits known not to be on the remote (unpushed): never used as an anchor. */
  skip?: ReadonlySet<string>;
  now?: () => number;
}

/** One call's commits with its own options: the unpushed ones change with the commits. */
export interface CommitAvatarsRequest {
  shas: readonly string[];
  options: CommitAvatarsOptions;
}

export interface ProjectCommitAvatars {
  /** SHA → avatar URL. Replaced (never mutated) when it grows, for React readers. */
  avatars: ReadonlyMap<string, string>;
  /** Commits a GitHub page named: nothing more to ask about them. */
  readonly covered: Set<string>;
  /** Anchor SHA → when GitHub answered with no commits for it. */
  readonly absent: Map<string, number>;
  /** No walk starts before this time: GitHub knew none of the last anchors asked. */
  pausedUntil: number;
  /** The walk in flight, and what a later call asked to cover after it. */
  walk: Promise<void> | null;
  queued: CommitAvatarsRequest | null;
}

export interface CommitAvatarsStore {
  project(projectId: string): ProjectCommitAvatars;
  avatarsOf(projectId: string | null | undefined): ReadonlyMap<string, string>;
  /** Add avatars to a project; readers are told only when one is new. */
  addAvatars(projectId: string, entries: Iterable<readonly [string, string]>): void;
  subscribe(listener: () => void): () => void;
}

function createCommitAvatarsStore(): CommitAvatarsStore {
  const projects = new Map<string, ProjectCommitAvatars>();
  const listeners = new Set<() => void>();

  const project = (projectId: string): ProjectCommitAvatars => {
    let state = projects.get(projectId);
    if (!state) {
      state = {
        avatars: NO_AVATARS,
        covered: new Set(),
        absent: new Map(),
        pausedUntil: 0,
        walk: null,
        queued: null,
      };
      projects.set(projectId, state);
    }
    return state;
  };

  return {
    project,
    avatarsOf: (projectId) =>
      projectId ? (projects.get(projectId)?.avatars ?? NO_AVATARS) : NO_AVATARS,
    addAvatars(projectId, entries) {
      const state = project(projectId);
      let next: Map<string, string> | null = null;
      for (const [sha, url] of entries) {
        if (state.avatars.get(sha) === url) continue;
        next ??= new Map(state.avatars);
        next.set(sha, url);
      }
      if (!next) return;
      state.avatars = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function getCommitAvatarsStore(layer: DataLayer = getDataLayer()): CommitAvatarsStore {
  return layer.own('commit-avatars', () => ({ value: createCommitAvatarsStore() }));
}
