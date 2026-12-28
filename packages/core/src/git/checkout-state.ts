/**
 * The one place that knows what is not committed in a folder (openspec
 * `git-repository-per-checkout`, D6). A folder is scanned once for every
 * question asked about it: its status, its uncommitted lines and its changed
 * files are derived from the same scan, so they cannot disagree.
 *
 * Stale-while-revalidate: a folder whose scan takes seconds answers with its
 * last scan at once and scans again in the background.
 *
 * Two ways to say the folder changed:
 *
 * - funny changed it, and whoever asked for that reads the result next: a git
 *   write made through this process says so itself, anything else calls
 *   `invalidateCheckout`. The last scan is dropped, and the next read waits for
 *   a scan started after the change.
 * - Its files changed by themselves (an agent's edit, the file watcher): ask
 *   with `fresh`. The last scan is only marked as old: the one who asks waits
 *   for a new scan, and the others get the last one until it ends, and are told
 *   when theirs was wrong.
 */

import { resolve } from 'node:path';

import { processError, type DomainError } from '@funny/shared/errors';
import { createStaleWhileRevalidate } from '@funny/shared/stale-while-revalidate';
import { err, ok, ResultAsync } from 'neverthrow';

import { getGitWriteGeneration } from './process.js';
import { scanWorkingTree, type WorkingTreeScan } from './working-tree.js';

const scans = createStaleWhileRevalidate<WorkingTreeScan, DomainError>({
  freshMs: 1_000,
  maxStaleMs: 5 * 60_000,
  capacity: 500,
  refreshConcurrency: 4,
});

/** Someone who was given a scan and wants to know when there is a newer one. */
interface Reader {
  served: boolean;
  onRefreshed: (scan: WorkingTreeScan) => void;
}

/** By folder. Emptied when no newer scan is coming. */
const readers = new Map<string, Set<Reader>>();
/** The last scan asked of each folder, until it ends. */
const running = new Map<string, symbol>();
/** A folder whose scans keep failing never empties its readers. */
const MAX_READERS = 200;

function addReader(key: string, onRefreshed: Reader['onRefreshed']): Reader {
  const all = readers.get(key) ?? new Set<Reader>();
  readers.set(key, all);
  const reader: Reader = { served: false, onRefreshed };
  all.add(reader);
  if (all.size > MAX_READERS) {
    const [oldest] = all;
    if (oldest) all.delete(oldest);
  }
  return reader;
}

/**
 * With a newer scan coming the readers stay, since it may differ where this one
 * does not. They are told all the same: a folder several agents work in may
 * always have a newer one coming.
 */
function tellReaders(key: string, scan: WorkingTreeScan, isLast: boolean): void {
  const all = readers.get(key);
  for (const reader of [...(all ?? [])]) {
    // One still waiting gets this scan, or a later one, as its answer.
    if (!reader.served) continue;
    if (isLast) all?.delete(reader);
    reader.onRefreshed(scan);
  }
  if (all?.size === 0) readers.delete(key);
}

export interface CheckoutScanOptions {
  /**
   * Wait for a scan started now instead of taking a recent answer. For a caller
   * that acts on the answer, or that knows the files just changed. Other readers
   * keep getting the last scan until this one ends.
   */
  fresh?: boolean;
  /**
   * Called with the next scan of the folder, whoever asked for it, and with each
   * one after it that was asked before it ended. The answer given now may be an
   * older one; `tellOnce` makes one notice of these.
   */
  onRefreshed?: (scan: WorkingTreeScan) => void;
}

/**
 * For a caller that gives out something read from a scan: `tell` is called once,
 * with the first later one that is not the same.
 */
export function tellOnce<T>(same: (a: T, b: T) => boolean, tell: (next: T) => void) {
  let served: T | undefined;
  let told = false;
  return {
    serve(value: T): T {
      served = value;
      return value;
    },
    next(value: T): void {
      if (told || served === undefined || same(served, value)) return;
      told = true;
      tell(value);
    },
  };
}

/** What is not committed in the folder `cwd`. */
export function getCheckoutScan(
  cwd: string,
  { fresh, onRefreshed }: CheckoutScanOptions = {},
): ResultAsync<WorkingTreeScan, DomainError> {
  const key = resolve(cwd);
  const reader = onRefreshed && addReader(key, onRefreshed);
  const lookup = async () => {
    const started = Symbol(key);
    running.set(key, started);
    const result = await scanWorkingTree(cwd).then(
      (scan) => ok(scan),
      (error) => err(processError(String(error), 1, '')),
    );
    const isLast = running.get(key) === started;
    if (isLast) running.delete(key);
    if (result.isOk()) tellReaders(key, result.value, isLast);
    return result;
  };
  const asked = { lookup, version: getGitWriteGeneration(cwd) };
  return new ResultAsync(
    (fresh ? scans.refresh(key, asked) : scans.get(key, asked)).then((result) => {
      if (reader) reader.served = true;
      return result;
    }),
  );
}

/**
 * funny changed the files or the index of `cwd` (every folder without it):
 * nothing read before is served again. For files that changed by themselves,
 * read with `fresh` instead, which keeps the last scan for the other readers.
 */
export function invalidateCheckout(cwd?: string): void {
  if (cwd === undefined) {
    scans.clear();
    readers.clear();
    return;
  }
  const key = resolve(cwd);
  scans.invalidateWhere((other) => other === key);
  // Whoever makes the change says so to its own viewers.
  readers.delete(key);
}
