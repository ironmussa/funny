/**
 * The one place that knows what is not committed in a folder (openspec
 * `git-repository-per-checkout`, D6). A folder is scanned once for every
 * question asked about it: its status, its uncommitted lines and its changed
 * files are derived from the same scan, so they cannot disagree.
 *
 * Stale-while-revalidate: a folder whose scan takes seconds answers with its
 * last scan at once and scans again in the background. A git write made
 * through this process, or `invalidateCheckout`, makes the next read wait for
 * a scan started after it.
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

/** By folder. Emptied by each scan, so it holds the readers of one scan. */
const readers = new Map<string, Set<Reader>>();
/** The last scan started of each folder: an older one that ends later tells nobody. */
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

function tellReaders(key: string, scan: WorkingTreeScan): void {
  const all = readers.get(key);
  for (const reader of [...(all ?? [])]) {
    // One still waiting gets this scan, or a later one, as its answer.
    if (!reader.served) continue;
    all?.delete(reader);
    reader.onRefreshed(scan);
  }
  if (all?.size === 0) readers.delete(key);
}

export interface CheckoutScanOptions {
  /**
   * Scan now instead of taking a recent answer. For a caller that acts on the
   * answer, or that knows the files just changed.
   */
  fresh?: boolean;
  /**
   * Called once with the next scan of the folder, whoever asked for it. The
   * answer given now may be an older one.
   */
  onRefreshed?: (scan: WorkingTreeScan) => void;
}

/** What is not committed in the folder `cwd`. */
export function getCheckoutScan(
  cwd: string,
  { fresh, onRefreshed }: CheckoutScanOptions = {},
): ResultAsync<WorkingTreeScan, DomainError> {
  const key = resolve(cwd);
  if (fresh) scans.invalidateWhere((other) => other === key);
  const reader = onRefreshed && addReader(key, onRefreshed);
  const lookup = async () => {
    const started = Symbol(key);
    running.set(key, started);
    const result = await scanWorkingTree(cwd).then(
      (scan) => ok(scan),
      (error) => err(processError(String(error), 1, '')),
    );
    if (running.get(key) === started) {
      running.delete(key);
      if (result.isOk()) tellReaders(key, result.value);
    }
    return result;
  };
  return new ResultAsync(
    scans.get(key, { lookup, version: getGitWriteGeneration(cwd) }).then((result) => {
      if (reader) reader.served = true;
      return result;
    }),
  );
}

/**
 * Something changed the files or the index of `cwd` (every folder without it):
 * nothing read before is served again.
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
