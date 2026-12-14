/**
 * The payload of a `worktree:created` thread event (`WorktreeCreatedEventData`),
 * parsed where the browser reads the stored event.
 */
import { z } from 'zod';

import { parseExternalPayload, parseStoredJson, type JsonValue } from '../json-validation.js';
import type { WorktreeCreatedEventData } from '../types/thread-events.js';

const LABEL = 'worktree:created';

const worktreeCreatedStepSchema = z.object({
  label: z.string(),
  status: z.enum(['pending', 'running', 'completed', 'failed']),
  error: z.string().optional(),
});

export const worktreeCreatedEventDataSchema = z.object({
  ok: z.boolean(),
  branch: z.string(),
  baseBranch: z.string().optional(),
  worktreePath: z.string().optional(),
  steps: z.array(worktreeCreatedStepSchema),
  error: z.string().optional(),
}) satisfies z.ZodType<WorktreeCreatedEventData>;

/**
 * The event's payload, or null when it is not one. `data` is the JSON text as
 * stored, or the value a loaded thread's events already decoded.
 */
export function parseWorktreeCreatedEventData(
  data: string | JsonValue,
): WorktreeCreatedEventData | null {
  const text = z.string().safeParse(data);
  const parsed = text.success
    ? parseStoredJson(worktreeCreatedEventDataSchema, text.data, LABEL)
    : parseExternalPayload(worktreeCreatedEventDataSchema, data, LABEL);
  return parsed.ok ? parsed.value : null;
}
