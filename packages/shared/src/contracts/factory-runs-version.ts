import { z } from 'zod';

import type { FactoryRun } from './factory';

/**
 * A project's run list, read only when it changed (`factory.runsSince`). The
 * board polls the list every few seconds, and a project's ended runs carry
 * their proofs, reviews and triage: hundreds of KB that are the same at every
 * poll. The caller sends the `version` of the list it holds; the answer has
 * `runs: null` when the list is still that one. When it changed, a caller that
 * takes `changes` gets only the runs that differ from its version while the
 * server remembers that version (`FactoryRunsMemory`); the whole list otherwise.
 *
 * `factory.runs` keeps answering the bare list, so a client from before this
 * procedure works unchanged.
 */
export const factoryRunsSinceInput = z
  .object({
    projectId: z.string().min(1),
    /** The version of the list the caller holds; absent on its first read. */
    version: z.string().min(1).max(64).optional(),
    /** The caller applies `changes`; one from before they existed would read them as "unchanged". */
    changes: z.boolean().optional(),
  })
  .strict();

export interface FactoryRunsSince<Run = FactoryRun> {
  version: string;
  /** `null`: the list is still the one of the caller's `version`, but for `changes`. */
  runs: Run[] | null;
  /** What turns the list of the caller's `version` into the one of `version`. */
  changes?: FactoryRunsChanges<Run>;
}

export interface FactoryRunsChanges<Run = FactoryRun> {
  /** Every run of the list now, in its order: a run left out was removed. */
  ids: string[];
  /** The runs that are new or differ. */
  runs: Run[];
}

/**
 * A hash of a text with its length. A collision would only keep a board on its
 * copy until the text changes again.
 * cyrb53 (public domain): two 32-bit lanes, 53 bits, no dependency, so the
 * router (which may import no server code) computes it.
 */
function hashOf(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hash = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `${text.length.toString(36)}-${hash.toString(36)}`;
}

/** The hash of each run of a list, by its id, in the list's order. */
type RunHashes = ReadonlyMap<string, string>;

function hashesOf(runs: readonly { id: string }[]): RunHashes {
  return new Map(runs.map((run) => [run.id, hashOf(JSON.stringify(run))]));
}

/** The version of a run list: a hash of its runs' ids and hashes, in order. */
function versionOf(hashes: RunHashes): string {
  return hashOf(JSON.stringify([...hashes]));
}

/** Lists remembered at once, some 15 KB for 200 runs. */
const REMEMBERED_LISTS = 100;

/**
 * The lists this process answered last: the hashes of their runs, not the runs.
 * Kept per `scope` (the reader and their project), so a version only ever
 * compares a reader's list with their own. A version it does not know (an old
 * one, one of another process or from before a restart) reads the whole list.
 */
export class FactoryRunsMemory {
  /** Insertion order is recency order. */
  private readonly lists = new Map<string, RunHashes>();

  constructor(private readonly limit = REMEMBERED_LISTS) {}

  /** The answer to a `runsSince` read of `runs`. */
  answer<Run extends { id: string }>(
    scope: string,
    runs: Run[],
    held: { version?: string; changes?: boolean },
  ): FactoryRunsSince<Run> {
    const hashes = hashesOf(runs);
    const version = versionOf(hashes);
    const before = held.version ? this.lists.get(keyOf(scope, held.version)) : undefined;
    if (held.changes) this.remember(keyOf(scope, version), hashes);
    if (held.version === version) return { version, runs: null };
    if (!held.changes || !before) return { version, runs };
    return {
      version,
      runs: null,
      changes: {
        ids: [...hashes.keys()],
        runs: runs.filter((run) => before.get(run.id) !== hashes.get(run.id)),
      },
    };
  }

  private remember(key: string, hashes: RunHashes): void {
    this.lists.delete(key);
    this.lists.set(key, hashes);
    for (const oldest of this.lists.keys()) {
      if (this.lists.size <= this.limit) break;
      this.lists.delete(oldest);
    }
  }
}

function keyOf(scope: string, version: string): string {
  return `${scope} ${version}`;
}

/** `held` with `changes` applied; `null` when it lacks a run they take for held. */
export function applyFactoryRunsChanges<Run extends { id: string }>(
  held: readonly Run[],
  changes: FactoryRunsChanges<Run>,
): Run[] | null {
  const byId = new Map([...held, ...changes.runs].map((run) => [run.id, run]));
  const runs = changes.ids.flatMap((id) => byId.get(id) ?? []);
  return runs.length === changes.ids.length ? runs : null;
}
