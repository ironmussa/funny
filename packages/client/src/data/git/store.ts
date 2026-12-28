import type { GitStatusInfo } from '@funny/shared';
import { rootCheckoutKey } from '@funny/shared/git-checkout';

import type { DataLayer } from '../data-layer';
import { createEntityStore, type EntityStore } from '../entities';
import { readProjectHead } from '../projects/branches';
import { getDataLayer } from '../runtime';
import { readThreadRow } from '../threads/read';
import {
  changesOf,
  comparisonOf,
  placeStatus,
  type AnswerKind,
  type BranchComparison,
  type CheckoutState,
  type PlacedStatus,
  type ProjectGitStatus,
} from './entries';
import { comparisonKey, projectComparisonKey } from './keys';

/**
 * The session's Git state: one row per checkout and one per branch comparison
 * (`entries.ts`), fed by status requests (`actions.ts`) and realtime events.
 *
 * Several paths write the same row, so every write carries a token reserved
 * when its request was made, and a row is only overwritten by a newer one: a
 * slow answer asked for before a pull cannot land after the one asked for
 * because of it, and pin a stale "behind" badge.
 */

type CheckoutRow = CheckoutState & { id: string };
type ComparisonRow = BranchComparison & { id: string };

interface GitData {
  readonly checkouts: EntityStore<CheckoutRow>;
  readonly comparisons: EntityStore<ComparisonRow>;
  /** Newest token that wrote each row. */
  readonly checkoutSeq: Map<string, number>;
  readonly comparisonSeq: Map<string, number>;
  /** When an answer last proved the branch checked out in a project's folder. */
  readonly headProvenAt: Map<string, number>;
  /** Token of the last change noticed in each place a question is about (`ask.ts`). */
  readonly changedAt: Map<string, number>;
  seq: number;
}

export function getGitData(layer: DataLayer = getDataLayer()): GitData {
  return layer.own('git', () => {
    const data: GitData = {
      checkouts: createEntityStore<CheckoutRow>(layer, 'git-checkouts'),
      comparisons: createEntityStore<ComparisonRow>(layer, 'git-comparisons'),
      checkoutSeq: new Map(),
      comparisonSeq: new Map(),
      headProvenAt: new Map(),
      changedAt: new Map(),
      seq: 0,
    };
    return {
      value: data,
      dispose: () => {
        for (const store of [data.checkouts, data.comparisons]) {
          void store.collection.cleanup({ dependents: true }).catch(() => undefined);
        }
      },
    };
  });
}

/** Reserve the write token of a request being made, or of an event. */
export function nextGitSeq(data: GitData): number {
  return ++data.seq;
}

/** What was asked before now about this checkout or repository is old. */
export function markPlaceChanged(data: GitData, place: string): void {
  data.changedAt.set(place, nextGitSeq(data));
}

/** Write one row at `seq`: nothing when a newer write landed, or when it says the same. */
function writeRow<Row extends { id: string }>(
  applied: Map<string, number>,
  store: EntityStore<Row>,
  row: Row,
  seq: number,
): boolean {
  if (seq < (applied.get(row.id) ?? 0)) return false;
  applied.set(row.id, seq);
  // An unchanged row keeps its reference, so no view renders for it.
  if (JSON.stringify(store.getSynced(row.id)) !== JSON.stringify(row)) store.upsert([row]);
  return true;
}

export function writeCheckout(
  data: GitData,
  key: string,
  state: CheckoutState,
  seq: number,
): boolean {
  const before = data.checkouts.getSynced(key);
  const written = writeRow(data.checkoutSeq, data.checkouts, { id: key, ...state }, seq);
  // Its files are not the ones a diff read before showed.
  if (data.checkouts.getSynced(key) !== before) markPlaceChanged(data, key);
  return written;
}

function writeComparison(data: GitData, key: string, value: BranchComparison, seq: number): void {
  writeRow(data.comparisonSeq, data.comparisons, { id: key, ...value }, seq);
}

/**
 * The branch checked out in the project's folder, from whichever said it last:
 * the project's branch listing, or a status that proved it.
 */
function projectHead(projectId: string, layer: DataLayer): string | undefined {
  const data = getGitData(layer);
  const proven = data.checkouts.getSynced(rootCheckoutKey(projectId))?.branch;
  const provenAt = data.headProvenAt.get(projectId) ?? 0;
  const listed = readProjectHead(projectId, layer);
  if (!listed) return proven;
  return proven && provenAt > listed.readAt ? proven : listed.branch;
}

export function writePlaced(
  data: GitData,
  projectId: string,
  { checkout, comparison, provenHead }: PlacedStatus,
  seq: number,
): void {
  if (checkout) {
    const written = writeCheckout(data, checkout.key, checkout.state, seq);
    if (written && provenHead) data.headProvenAt.set(projectId, Date.now());
  }
  if (!comparison) return;
  const known = data.comparisons.getSynced(comparison.key);
  if (comparison.onlyIfUnknown && known) return;
  const value = { ...comparison.value };
  if (comparison.keepPullRequest && known) {
    value.prNumber = known.prNumber;
    value.prUrl = known.prUrl;
    value.prState = known.prState;
  }
  writeComparison(data, comparison.key, value, seq);
}

/**
 * Write the statuses a request or an event of token `seq` gave. A status of a
 * thread this session has no row of is dropped: no view shows it. Returns the
 * threads whose own branch the answer did not compare.
 */
export function writeStatuses(
  statuses: readonly GitStatusInfo[],
  { kind, seq }: { kind: AnswerKind; seq: number },
  layer: DataLayer = getDataLayer(),
): string[] {
  const data = getGitData(layer);
  const askAgain: string[] = [];
  // The ones with changes first: they prove which branch is checked out.
  const ordered = statuses.toSorted((a, b) => b.dirtyFileCount - a.dirtyFileCount);
  for (const status of ordered) {
    const thread = readThreadRow(status.threadId, layer);
    if (!thread) continue;
    const head = projectHead(thread.projectId, layer);
    const placed = placeStatus(thread, layer.userId, status, kind, head);
    writePlaced(data, thread.projectId, placed, seq);
    if (placed.askAgain) askAgain.push(thread.id);
  }
  return askAgain;
}

/** Write the status of a project's own folder. */
export function writeProjectStatus(
  projectId: string,
  status: ProjectGitStatus,
  seq: number,
  layer: DataLayer = getDataLayer(),
): void {
  const data = getGitData(layer);
  const changes = changesOf(status, projectHead(projectId, layer));
  writeCheckout(data, rootCheckoutKey(projectId), changes, seq);
  writeComparison(data, projectComparisonKey(projectId), comparisonOf(status), seq);
}

/** The pull request of a thread's branch, found apart from its status. */
export function writePullRequest(
  threadId: string,
  pr: Pick<GitStatusInfo, 'prNumber' | 'prUrl' | 'prState'>,
  layer: DataLayer = getDataLayer(),
): boolean {
  const data = getGitData(layer);
  const thread = readThreadRow(threadId, layer);
  const key = thread && comparisonKey(thread, layer.userId);
  const known = key ? data.comparisons.getSynced(key) : undefined;
  if (!known) return false;
  const { id, ...comparison } = known;
  const { prNumber, prUrl, prState } = pr;
  writeComparison(data, id, { ...comparison, prNumber, prUrl, prState }, nextGitSeq(data));
  return true;
}
