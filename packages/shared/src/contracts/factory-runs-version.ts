import { z } from 'zod';

import type { FactoryRun } from './factory';

/**
 * A project's run list, read only when it changed (`factory.runsSince`). The
 * board polls the list every few seconds, and a project's ended runs carry
 * their proofs, reviews and triage: hundreds of KB that are the same at every
 * poll. The caller sends the `version` of the list it holds; the answer has
 * `runs: null` when the list is still that one, and the whole list otherwise.
 *
 * `factory.runs` keeps answering the bare list, so a client from before this
 * procedure works unchanged.
 */
export const factoryRunsSinceInput = z
  .object({
    projectId: z.string().min(1),
    /** The version of the list the caller holds; absent on its first read. */
    version: z.string().min(1).max(64).optional(),
  })
  .strict();

export interface FactoryRunsSince<Run = FactoryRun> {
  version: string;
  /** `null`: the list is still the one of the caller's `version`. */
  runs: Run[] | null;
}

/**
 * The version of a run list: a hash of its JSON with its length. A collision
 * would only keep a board on its copy until the list changes again.
 * cyrb53 (public domain): two 32-bit lanes, 53 bits, no dependency, so the
 * router (which may import no server code) computes it.
 */
export function factoryRunsVersion(runs: readonly unknown[]): string {
  const text = JSON.stringify(runs);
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

/** The answer to a `runsSince` read of `runs` by a caller holding `version`. */
export function factoryRunsSince<Run = FactoryRun>(
  runs: Run[],
  version: string | undefined,
): FactoryRunsSince<Run> {
  const current = factoryRunsVersion(runs);
  return { version: current, runs: version === current ? null : runs };
}
