/**
 * What an action changed on the page, as `browser_act` tells the agent: the
 * lines of the latest snapshot that went and came, the requests that failed or
 * are still open, and the errors the page threw. It saves the agent the
 * snapshot it would take after each action.
 *
 * agent-browser reports the change with the action itself (`--observe`), for
 * the part of the page the latest snapshot showed. This module decides whether
 * that report can be given to the agent, and reads the page again when not.
 */

import type {
  DeltaSnapshot,
  FullSnapshot,
  ObservedNetwork,
} from '../browser-engine/agent-browser-schemas.js';
import { userHoldsPage } from '../browser-session/control.js';
import type { BrowserSession } from '../browser-session/session-record.js';
import type { PageDriver, SnapshotScope } from './page-driver.js';
import { untrusted } from './page-text.js';
import type { SnapshotChange } from './snapshot-refs.js';

const READ_TIMEOUT_MS = 10_000;
/** Longest wait for a page that replaced the observed one. */
const DOCUMENT_WAIT_MS = 5_000;
/** Removed lines are shown for orientation only; a list that went away needs no more. */
const MAX_REMOVED_LINES = 20;

type ObservedPage = Pick<BrowserSession, 'refs' | 'userHeldSince' | 'pendingDialog'>;
type ObservingDriver = Pick<
  PageDriver,
  'lastObservation' | 'snapshot' | 'snapshotChanges' | 'waitForDocument'
>;

/** The agent may not read the page now: the user holds it, or a dialog froze it. */
function hidden(s: ObservedPage): boolean {
  return userHoldsPage(s) || s.pendingDialog !== null;
}

/** A full snapshot of the same part of the page, or of all of it when that part is gone. */
async function readWhole(s: ObservedPage, driver: ObservingDriver): Promise<SnapshotChange | null> {
  const epoch = s.refs.epoch;
  let scope: SnapshotScope = s.refs.scope;
  let snapshot: FullSnapshot;
  try {
    snapshot = await driver.snapshot(scope, READ_TIMEOUT_MS);
  } catch (error) {
    if (!scope.selector) throw error;
    scope = { ...scope, selector: undefined };
    snapshot = await driver.snapshot(scope, READ_TIMEOUT_MS);
  }
  // The page moved on, or changed hands, while it was read.
  if (hidden(s) || s.refs.epoch !== epoch) return null;
  s.refs.recordSnapshot(snapshot.tree, snapshot.revision, scope);
  return { kind: 'full', tree: snapshot.tree };
}

/** The page after the action, applied to the agent's refs; null when it cannot be told. */
async function readChange(
  s: ObservedPage,
  driver: ObservingDriver,
  actionEpoch: number,
): Promise<SnapshotChange | null> {
  // A navigation or a new tab after the action's own report: that was the page before.
  if (s.refs.epoch !== actionEpoch) {
    await driver.waitForDocument(DOCUMENT_WAIT_MS);
    return hidden(s) ? null : readWhole(s, driver);
  }
  let change: DeltaSnapshot | undefined;
  const observation = driver.lastObservation();
  if (observation) change = observation.snapshot;
  // Mouse presses at coordinates report nothing by themselves.
  else change = await driver.snapshotChanges(s.refs.scope, READ_TIMEOUT_MS).catch(() => undefined);
  if (hidden(s)) return null;
  if (change && s.refs.epoch === actionEpoch) {
    const applied = s.refs.applyChange(change);
    if (applied) return applied;
  }
  return readWhole(s, driver);
}

function scopeNote({ interactive, selector }: SnapshotScope): string {
  const parts = [
    interactive ? 'only elements you can act on, and headings' : '',
    selector ? `only under ${selector}` : '',
  ].filter(Boolean);
  return parts.length > 0 ? ` (${parts.join('; ')}, like your last snapshot)` : '';
}

function changeLines(change: Extract<SnapshotChange, { kind: 'delta' }>): string {
  const removed = change.removed.slice(0, MAX_REMOVED_LINES).map((line) => `- ${line}`);
  const more = change.removed.length - removed.length;
  if (more > 0) removed.push(`- … ${more} more line(s)`);
  return [...removed, ...change.added.map((line) => `+ ${line}`)].join('\n');
}

function pageText(change: SnapshotChange, scope: SnapshotScope): string {
  const note = scopeNote(scope);
  if (change.kind === 'unchanged') {
    return `The page did not change${note}. A change that comes later is not seen: wait for it with browser_wait_for.`;
  }
  if (change.kind === 'full') {
    return `The page now${note}; only these refs are valid:\n${untrusted('snapshot', change.tree)}`;
  }
  return `What changed on the page${note}, "-" before and "+" now. Refs on "+" lines and on the rest of the page are valid:\n${untrusted('changes', changeLines(change))}`;
}

function networkText(network: ObservedNetwork | undefined): string | null {
  if (!network) return null;
  const lines = [
    ...network.failed.map((r) => `failed: ${r.method} ${r.url} ${r.status ?? r.error ?? ''}`),
    network.failedMore ? `failed: ${network.failedMore} more` : '',
    ...network.pending.map((r) => `still loading: ${r.method} ${r.url}`),
    network.pendingMore ? `still loading: ${network.pendingMore} more` : '',
    ...network.pageErrors.map((error) => `page error: ${error}`),
  ].filter(Boolean);
  if (lines.length === 0) return null;
  return `Requests and errors of this action:\n${untrusted('network', lines.join('\n'))}`;
}

/**
 * What to tell the agent about the page after its action, or null when it may
 * not see it (the user took it, or a dialog is open). `actionEpoch` is the
 * refs' epoch when the action's command ended. Never fails: the action was
 * done, and an error would make the agent repeat it.
 */
export async function observedText(
  s: ObservedPage,
  driver: ObservingDriver,
  actionEpoch: number,
): Promise<string | null> {
  const change = await readChange(s, driver, actionEpoch).catch(() => null);
  if (hidden(s)) return null;
  const page = change
    ? pageText(change, s.refs.scope)
    : 'The page could not be read after the action. Call browser_snapshot to see it.';
  const network = networkText(driver.lastObservation()?.network);
  return network ? `${page}\n${network}` : page;
}
