/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: infrastructure
 *
 * Watches of the files of the checkouts a user has open, so an edit nobody
 * staged is seen (openspec `follow-open-checkout`, D2). Bounded, since each
 * folder costs one inotify watch and each checkout two inotify instances: a
 * checkout over a limit is not watched and relies on the client's poll.
 */

import { watchCheckoutFiles, type CheckoutFilesWatch } from '@funny/core/git';

import { log } from '../lib/logger.js';

const NAMESPACE = 'git-watcher';

/** Checkouts whose files are watched at once. */
export const MAX_WATCHED_CHECKOUTS = 8;
/** Folders watched in one checkout. */
const MAX_FOLDERS = 8192;
/** Wait before the first report, so one save is one report. */
const SETTLE_MS = 300;
/** Between two reports of one checkout: a throttle, so constant writes still report. */
const MIN_INTERVAL_MS = 3_000;

interface Entry {
  watch: CheckoutFilesWatch;
  onChange: () => void;
  timer: ReturnType<typeof setTimeout> | null;
  reportedAt: number;
}

const entries = new Map<string, Entry>();

/** Checkouts that cannot be watched, so a renewed lease does not try (and log) again. */
const refused = new Set<string>();

function schedule(entry: Entry): void {
  if (entry.timer) return;
  const wait = Math.max(SETTLE_MS, entry.reportedAt + MIN_INTERVAL_MS - Date.now());
  entry.timer = setTimeout(() => {
    entry.timer = null;
    entry.reportedAt = Date.now();
    entry.onChange();
  }, wait);
}

function refuse(checkout: string, reason: string): void {
  refused.add(checkout);
  log.warn('Git watcher: the files of an open checkout are not watched', {
    namespace: NAMESPACE,
    checkout,
    reason,
  });
}

/**
 * Watch the files of `checkout` and call `onChange` when some changed. True
 * when they are watched, by this call or an earlier one.
 */
export function watchFilesOf(checkout: string, onChange: () => void): boolean {
  const existing = entries.get(checkout);
  if (existing) return true;
  if (refused.has(checkout) || entries.size >= MAX_WATCHED_CHECKOUTS) return false;
  const watch = watchCheckoutFiles(checkout, MAX_FOLDERS, {
    onChange: () => {
      const entry = entries.get(checkout);
      if (entry) schedule(entry);
    },
    onStopped: (reason) => {
      unwatchFilesOf(checkout);
      refuse(checkout, reason);
    },
  });
  if (watch.isErr()) {
    refuse(checkout, watch.error.message);
    return false;
  }
  entries.set(checkout, { watch: watch.value, onChange, timer: null, reportedAt: 0 });
  return true;
}

/** Stop watching the files of `checkout`; the next watch tries again. */
export function unwatchFilesOf(checkout: string): void {
  refused.delete(checkout);
  const entry = entries.get(checkout);
  if (!entry) return;
  entries.delete(checkout);
  if (entry.timer) clearTimeout(entry.timer);
  entry.watch.close();
}
