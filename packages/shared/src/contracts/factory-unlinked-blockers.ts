import { z } from 'zod';

/**
 * What the `## Blocked by` section of an issue's text names (issue #798). Only
 * a notice: the factory waits for the tracker's own relation alone.
 */
export const factoryUnlinkedBlockersSchema = z.object({
  /** Every other issue of the repository the section names, as last looked at. */
  named: z.array(z.number()),
  /** Those that were open and not in the tracker's "blocked by" relation. */
  unlinked: z.array(z.number()),
});
export type FactoryUnlinkedBlockers = z.infer<typeof factoryUnlinkedBlockersSchema>;
