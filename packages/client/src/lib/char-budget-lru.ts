/**
 * An LRU cache bounded both by entry count and by the characters its entries
 * retain, for caches keyed by (often long) text: message contents, diff lines.
 *
 * A count cap alone lets a few huge entries hold megabytes. The caller states
 * each entry's size in characters (the key plus what the value retains); an
 * entry larger than the whole budget is not kept.
 *
 * An entry may name an `owner` (a message id). Setting a new key for the same
 * owner drops the owner's previous entry, so content that changes in place
 * (a streamed message arrives cumulatively) keeps one entry instead of one per
 * version. Only the owner that first stored a key owns it: a second owner of
 * the same text shares the entry without claiming it.
 */
interface Entry<V> {
  value: V;
  chars: number;
  owner?: string;
}

export class CharBudgetLru<V> {
  private readonly entries = new Map<string, Entry<V>>();
  private readonly keyByOwner = new Map<string, string>();
  private retainedChars = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxChars: number,
  ) {}

  /** The value under `key`, marked as most recently used. */
  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V, chars: number, owner?: string): void {
    if (owner !== undefined) {
      const previous = this.keyByOwner.get(owner);
      if (previous !== undefined && previous !== key) this.delete(previous);
    }
    const existing = this.entries.get(key);
    if (existing) this.delete(key);
    if (chars > this.maxChars) return;

    // The first owner of a key keeps it (see the class comment).
    const entryOwner = existing?.owner ?? owner;
    this.entries.set(key, { value, chars, owner: entryOwner });
    this.retainedChars += chars;
    if (entryOwner !== undefined) this.keyByOwner.set(entryOwner, key);

    while (this.entries.size > this.maxEntries || this.retainedChars > this.maxChars) {
      const oldest: string | undefined = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.retainedChars -= entry.chars;
    if (entry.owner !== undefined && this.keyByOwner.get(entry.owner) === key) {
      this.keyByOwner.delete(entry.owner);
    }
  }

  clear(): void {
    this.entries.clear();
    this.keyByOwner.clear();
    this.retainedChars = 0;
  }

  get size(): number {
    return this.entries.size;
  }

  get chars(): number {
    return this.retainedChars;
  }
}
