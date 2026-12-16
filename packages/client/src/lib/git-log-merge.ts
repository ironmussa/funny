export interface HashIdentifiedEntry {
  hash: string;
}

export function uniqueLogEntriesByHash<T extends HashIdentifiedEntry>(entries: T[]): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];

  for (const entry of entries) {
    if (seen.has(entry.hash)) continue;
    seen.add(entry.hash);
    unique.push(entry);
  }

  return unique;
}

export function mergeLogEntriesByHash<T extends HashIdentifiedEntry>(current: T[], next: T[]): T[] {
  if (current.length === 0) return uniqueLogEntriesByHash(next);
  if (next.length === 0) return current;

  const seen = new Set(current.map((entry) => entry.hash));
  const merged = [...current];

  for (const entry of next) {
    if (seen.has(entry.hash)) continue;
    seen.add(entry.hash);
    merged.push(entry);
  }

  return merged.length === current.length ? current : merged;
}

/**
 * A reloaded first page, sharing what did not change with the page shown: an
 * entry equal to the shown one of its hash is that same object, and a page
 * equal to the shown one is that same array. The graph's layout and its rows
 * are memoized on these references, so a reload that finds no new commit
 * (the auto-refresh after a status or refs change) renders nothing again.
 */
export function keepUnchangedEntries<T extends HashIdentifiedEntry>(current: T[], next: T[]): T[] {
  if (current.length === 0) return next;
  const currentByHash = new Map(current.map((entry) => [entry.hash, entry]));
  let same = current.length === next.length;
  const kept = next.map((entry, index) => {
    const shown = currentByHash.get(entry.hash);
    const keep = shown !== undefined && JSON.stringify(shown) === JSON.stringify(entry);
    if (!keep || current[index] !== shown) same = false;
    return keep ? shown : entry;
  });
  return same ? current : kept;
}

/** The same set when it holds the same hashes, so what is memoized on it stays. */
export function keepUnchangedHashes(current: Set<string>, next: Set<string>): Set<string> {
  if (current.size !== next.size) return next;
  for (const hash of next) if (!current.has(hash)) return next;
  return current;
}
