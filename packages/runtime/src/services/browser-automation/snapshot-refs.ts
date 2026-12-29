/**
 * Element-reference expiry for agent snapshots.
 *
 * agent-browser's snapshot tags elements with `ref=eN` and resolves `@eN`, but
 * it keeps old refs resolvable across snapshots and navigations — and ref
 * numbers get reused, so a stale `e5` can silently hit a different element. We therefore scope refs to a snapshot
 * *generation*: a ref is only usable if it appeared in the latest snapshot and
 * nothing has invalidated that snapshot since (navigation, a newer snapshot,
 * or a change of control between user and agent).
 *
 * After an action the page is reported as a change of the latest snapshot, so
 * the snapshot's tree is kept here and the change applied to it: the refs of
 * the resulting tree are the valid ones.
 */

import type { DeltaSnapshot } from '../browser-engine/agent-browser-schemas.js';
import type { SnapshotScope } from './page-driver.js';

export type RefInvalidationReason = 'navigation' | 'snapshot' | 'control';

export type RefCheck =
  | { ok: true }
  | { ok: false; reason: 'no-snapshot' | 'unknown-ref' | RefInvalidationReason };

// A ref is written alone, `[ref=e1]`, or with the element's other attributes:
// `[level=1, ref=e1]`.
const REF_PATTERN = /(?:\[|,\s*)ref=(e\d+)(?=[\],])/g;

/** Extract every `[ref=eN]` id from an AI snapshot. */
export function extractRefs(snapshot: string): Set<string> {
  const refs = new Set<string>();
  for (const match of snapshot.matchAll(REF_PATTERN)) refs.add(match[1]);
  return refs;
}

/** What an observed change did to the latest snapshot. */
export type SnapshotChange =
  | { kind: 'full'; tree: string }
  | { kind: 'unchanged' }
  | { kind: 'delta'; removed: string[]; added: string[] };

/** The snapshot the valid refs come from. */
interface LatestSnapshot {
  lines: string[];
  /** The engine's number for it, which the next change names as its base. */
  revision: number | null;
}

export class RefGenerations {
  private generation = 0;
  private refs: Set<string> | null = null;
  private latest: LatestSnapshot | null = null;
  /** Refs known from the annotated screenshot only. */
  private labelled: string[] = [];
  private invalidatedBy: RefInvalidationReason | null = null;
  private invalidations = 0;
  private latestScope: SnapshotScope = {};

  /** Which part of the page the latest snapshot shows; changes are told for that part. */
  get scope(): SnapshotScope {
    return this.latestScope;
  }

  /** Grows each time the refs are dropped, to see whether that happened during a read. */
  get epoch(): number {
    return this.invalidations;
  }

  /** Record a new snapshot; refs from earlier snapshots stop being valid. */
  recordSnapshot(tree: string, revision: number | null = null, scope: SnapshotScope = {}): number {
    this.generation += 1;
    this.refs = extractRefs(tree);
    this.latest = { lines: tree.split('\n'), revision };
    this.labelled = [];
    this.latestScope = scope;
    this.invalidatedBy = null;
    return this.generation;
  }

  /**
   * Bring the latest snapshot up to date with what an action reported. Null
   * when the change is against a snapshot the agent does not have (dropped, or
   * read meanwhile without telling it): only a full snapshot helps then.
   */
  applyChange(change: DeltaSnapshot): SnapshotChange | null {
    if (change.kind === 'full') {
      this.recordSnapshot(change.tree, change.revision, this.latestScope);
      return { kind: 'full', tree: change.tree };
    }
    const latest = this.latest;
    if (!latest || latest.revision !== change.baseRevision) return null;
    latest.revision = change.revision;
    if (change.kind === 'unchanged' || !change.treeChange) return { kind: 'unchanged' };
    const { startLine, deleteCount, lines } = change.treeChange;
    const removed = latest.lines.splice(startLine, deleteCount, ...lines);
    this.generation += 1;
    this.refs = extractRefs(latest.lines.join('\n'));
    for (const ref of this.labelled) this.refs.add(ref);
    return { kind: 'delta', removed, added: lines };
  }

  /**
   * Accept also the refs labelled on the screenshot returned with the latest
   * snapshot: it covers the whole page when the snapshot shows only a part.
   * Nothing when that snapshot was invalidated meanwhile.
   */
  addLabelled(refs: string[]): void {
    if (!this.refs) return;
    this.labelled = refs;
    for (const ref of refs) this.refs.add(ref);
  }

  /** Drop the current snapshot's refs (navigation or control change). */
  invalidate(reason: Exclude<RefInvalidationReason, 'snapshot'>): void {
    this.invalidations += 1;
    if (!this.refs) return;
    this.refs = null;
    this.latest = null;
    this.labelled = [];
    this.invalidatedBy = reason;
  }

  check(ref: string): RefCheck {
    if (!this.refs) {
      return { ok: false, reason: this.invalidatedBy ?? 'no-snapshot' };
    }
    if (this.refs.has(ref)) return { ok: true };
    return { ok: false, reason: this.generation > 1 ? 'snapshot' : 'unknown-ref' };
  }
}
