/**
 * The payload of a `sandbox:recovered` thread event: a new sandbox took the
 * place of a lost one, with the last copy of the thread's work, or none was found.
 */
import { z } from 'zod';

import { parseExternalPayload, parseStoredJson, type JsonValue } from '../json-validation.js';

const LABEL = 'sandbox:recovered';

const sandboxRecoveredEventDataSchema = z.discriminatedUnion('found', [
  z.object({ found: z.literal(true), savedAt: z.string() }),
  z.object({ found: z.literal(false) }),
]);

export type SandboxRecoveredEventData = z.infer<typeof sandboxRecoveredEventDataSchema>;

/**
 * The event's payload, or null when it is not one. `data` is the JSON text as
 * stored, or the value a loaded thread's events already decoded.
 */
export function parseSandboxRecoveredEventData(
  data: string | JsonValue,
): SandboxRecoveredEventData | null {
  const text = z.string().safeParse(data);
  const parsed = text.success
    ? parseStoredJson(sandboxRecoveredEventDataSchema, text.data, LABEL)
    : parseExternalPayload(sandboxRecoveredEventDataSchema, data, LABEL);
  return parsed.ok ? parsed.value : null;
}
