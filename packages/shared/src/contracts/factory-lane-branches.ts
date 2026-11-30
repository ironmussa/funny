/**
 * Changing the branches of an existing lane of a member's issue factory
 * (openspec factory-lanes): its own subpath, beside `factory.ts`.
 */
import { z } from 'zod';

import { factoryBaseBranchSchema } from './factory.js';

const projectId = z.string().min(1);

/**
 * Change the branches of a lane that exists: the one it starts from and syncs
 * with, and the one "Finish lane" merges it into. Absent: unchanged; empty:
 * back to the factory's setting ("Merge into" / "Finish into").
 */
export const setFactoryLaneBranchesInput = z
  .object({
    projectId,
    name: z.string().trim().min(1).max(128),
    baseBranch: factoryBaseBranchSchema.optional(),
    finishBranch: factoryBaseBranchSchema.optional(),
  })
  .strict()
  .refine((input) => input.baseBranch !== undefined || input.finishBranch !== undefined, {
    message: 'Name the base branch, the finish branch or both',
  });
export type SetFactoryLaneBranchesInput = z.input<typeof setFactoryLaneBranchesInput>;

export interface FactoryLaneBranchesResult {
  /** The lane's own base branch now; null: the factory's "Merge into". */
  baseBranch: string | null;
  /** The lane's own finish branch now; null: the factory's "Finish into". */
  finishBranch: string | null;
  /** Whether the base changed, so the next sync brings in the new one. */
  baseChanged: boolean;
}
