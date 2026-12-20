import { githubApi } from '@/lib/api/github';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { getCommitAvatarsStore, type ProjectCommitAvatars } from './store';

/** Commits per GitHub page (its maximum). */
const PAGE_SIZE = 100;
/** Pages one call may read: a longer history is covered as more of it is shown. */
const MAX_PAGES_PER_WALK = 8;
/**
 * Anchors in a row GitHub may know nothing about before the walk gives up: a
 * repository that is not on GitHub answers every anchor with no commits.
 */
const MAX_EMPTY_ANSWERS = 3;
/** An anchor GitHub had no history for is asked again after this (it may be pushed by then). */
const ABSENT_RETRY_MS = 5 * 60_000;

export interface CommitAvatarsOptions {
  /** Commits known not to be on the remote (unpushed): never used as an anchor. */
  skip?: ReadonlySet<string>;
  now?: () => number;
}

function nextAnchor(
  state: ProjectCommitAvatars,
  shas: readonly string[],
  skip: ReadonlySet<string> | undefined,
  now: number,
): string | undefined {
  return shas.find((sha) => {
    if (state.covered.has(sha) || skip?.has(sha)) return false;
    const absentAt = state.absent.get(sha);
    return absentAt === undefined || now - absentAt >= ABSENT_RETRY_MS;
  });
}

/**
 * Read GitHub's commit pages until every commit of `shas` was asked about.
 * Each page is anchored at the first commit not yet covered and covers every
 * commit it names, whether GitHub links it to an account or not, so a commit
 * without an avatar costs no request of its own.
 */
async function walk(
  projectId: string,
  shas: readonly string[],
  options: CommitAvatarsOptions,
  layer: DataLayer,
): Promise<void> {
  const store = getCommitAvatarsStore(layer);
  const state = store.project(projectId);
  const now = options.now ?? Date.now;
  let pages = 0;
  let empty = 0;
  while (pages < MAX_PAGES_PER_WALK && empty < MAX_EMPTY_ANSWERS && !layer.disposed) {
    const anchor = nextAnchor(state, shas, options.skip, now());
    if (!anchor) break;
    pages += 1;
    const result = await githubApi.githubCommitAuthors(projectId, {
      sha: anchor,
      per_page: PAGE_SIZE,
    });
    if (layer.disposed) return;
    // A failed read covers nothing: the next call asks again.
    if (result.isErr()) break;
    const { authors } = result.value;
    // A runner from before `shas` names only the commits that have an avatar.
    const named = result.value.shas ?? authors.map((author) => author.sha);
    if (named.length === 0) {
      state.absent.set(anchor, now());
      empty += 1;
      continue;
    }
    empty = 0;
    state.absent.delete(anchor);
    state.covered.add(anchor);
    for (const sha of named) state.covered.add(sha);
    store.addAvatars(
      projectId,
      authors.filter((a) => a.avatar_url).map((a) => [a.sha, a.avatar_url] as const),
    );
  }
  // GitHub knows none of these commits (not a GitHub repository, or a run of
  // local commits): leave the project alone for a while instead of asking about
  // three more anchors each time the graph reloads.
  if (empty >= MAX_EMPTY_ANSWERS) state.pausedUntil = now() + ABSENT_RETRY_MS;
}

/**
 * Make sure GitHub was asked about the commits of `shas` (the commit graph's
 * loaded rows, newest first). One walk runs per project at a time; a call
 * during it is run after it, with the latest commits only.
 */
export function ensureCommitAvatars(
  projectId: string,
  shas: readonly string[],
  options: CommitAvatarsOptions = {},
  layer: DataLayer = getDataLayer(),
): Promise<void> {
  if (layer.disposed || shas.length === 0) return Promise.resolve();
  const state = getCommitAvatarsStore(layer).project(projectId);
  if (state.walk) {
    state.queued = shas;
    return state.walk;
  }
  const now = (options.now ?? Date.now)();
  // Paused, or nothing to ask: no request and no walk.
  if (now < state.pausedUntil || !nextAnchor(state, shas, options.skip, now)) {
    return Promise.resolve();
  }
  const run = async (): Promise<void> => {
    let current: readonly string[] | null = shas;
    while (current && !layer.disposed) {
      await walk(projectId, current, options, layer);
      current = state.queued;
      state.queued = null;
    }
  };
  state.walk = run().finally(() => {
    state.walk = null;
    state.queued = null;
  });
  return state.walk;
}
