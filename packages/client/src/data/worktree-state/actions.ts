import type { DomainError } from '@funny/shared/errors';
import type { WorktreeState } from '@funny/shared/worktree-state';
import type { ResultAsync } from 'neverthrow';

import { api } from '@/lib/api';
import { createClientLogger } from '@/lib/client-logger';
import { metric } from '@/lib/telemetry';

import type { DataLayer } from '../data-layer';
import { fetchForThread, forgetMissingWorktree } from '../git-status/actions';
import { getDataLayer } from '../runtime';
import { writeWorktreeState } from './queries';

/**
 * The actions of a thread whose checkout is gone (openspec
 * `missing-worktree-state`). The UI waits on them, so they are plain requests
 * whose answer (the new state) is recorded, then the thread's git status is
 * asked again. The runner re-reads the state and refuses one it no longer
 * allows; the caller shows that refusal.
 */

const log = createClientLogger('worktree-state');

type WorktreeAction = 'restore' | 'continue';

async function run(
  threadId: string,
  action: WorktreeAction,
  call: () => ResultAsync<WorktreeState, DomainError>,
  layer: DataLayer,
): Promise<DomainError | null> {
  const result = await call();
  metric('thread.worktree_recovery', 1, {
    unit: '1',
    attributes: { action, outcome: result.isOk() ? 'ok' : 'refused' },
  });
  if (result.isErr()) {
    log.warn('worktree action refused', { threadId, action, error: result.error.message });
    return result.error;
  }
  writeWorktreeState(threadId, result.value, layer);
  forgetMissingWorktree(threadId, layer);
  void fetchForThread(threadId, true, layer);
  return null;
}

/** Restore worktree (its branch exists) or Recover commits (lost, recoverable): same path. */
export function restoreWorktree(threadId: string, layer: DataLayer = getDataLayer()) {
  return run(threadId, 'restore', () => api.restoreWorktree(threadId), layer);
}

/** Continue in a new worktree: a new branch from the base, same thread. */
export function continueInNewWorktree(threadId: string, layer: DataLayer = getDataLayer()) {
  return run(threadId, 'continue', () => api.continueInNewWorktree(threadId), layer);
}

/** Threads this session already asked to settle: the server decides once, ask once. */
const settled = new WeakMap<DataLayer, Set<string>>();

/**
 * The thread's work is in its base: ask the server to move it to done. The
 * server moves it only the first time (never back after the user moved it out
 * of done), so asking once per session is enough.
 */
export function settleIntegratedThread(threadId: string, layer: DataLayer = getDataLayer()): void {
  let asked = settled.get(layer);
  if (!asked) {
    asked = new Set();
    settled.set(layer, asked);
  }
  if (asked.has(threadId)) return;
  asked.add(threadId);
  void api.settleIntegrated(threadId).match(
    ({ moved }) => {
      if (moved) log.info('integrated thread moved to done', { threadId });
    },
    (error) => log.warn('settle integrated failed', { threadId, error: error.message }),
  );
}
