/**
 * The kind of change of a factory run (openspec factory-change-kinds): what a
 * member sets, and whose word counts. Triage's own is in its contract
 * (`factory-spec.ts`).
 */

import { z } from 'zod';

import {
  contractOf,
  factoryChangeKindSchema,
  type FactoryChangeKind,
  type FactoryTriage,
} from './factory-spec.js';

/** A member saying what kind of change a run is (openspec factory-change-kinds, D5). */
export const factoryChangeKindInput = z
  .object({ projectId: z.string().min(1), runId: z.string().min(1), kind: factoryChangeKindSchema })
  .strict();

/** The kind a member set on a run: it takes the place of triage's. */
export const factoryMemberChangeKindSchema = z.object({
  kind: factoryChangeKindSchema,
  userId: z.string(),
  at: z.string(),
});
export type FactoryMemberChangeKind = z.infer<typeof factoryMemberChangeKindSchema>;

/** The kind a run is taken as, and who said so (null: nobody). */
export interface RunChangeKind {
  kind: FactoryChangeKind;
  by: 'member' | 'triage' | null;
}

/**
 * The kind of change a run is taken as, and who said so: a member, else
 * triage's contract, else nobody (`behavior`). What the flow allows and what
 * the pull request's files show are checked where the proof runs.
 */
export function runChangeKind(run: {
  triage: FactoryTriage | null;
  changeKind: FactoryMemberChangeKind | null;
}): RunChangeKind {
  if (run.changeKind) return { kind: run.changeKind.kind, by: 'member' };
  // An approved spec's contract is the team's, and names no kind.
  const proposed = run.triage?.fromSpec ? undefined : contractOf(run)?.changeKind;
  return proposed ? { kind: proposed, by: 'triage' } : { kind: 'behavior', by: null };
}
