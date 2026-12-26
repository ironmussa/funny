/**
 * The payload of an `automation:failed` thread event: why the automation run
 * of the thread failed, when its agent itself ended well.
 */
import { z } from 'zod';

import { parseExternalPayload, parseStoredJson, type JsonValue } from '../json-validation.js';

export const AUTOMATION_FAILED_EVENT = 'automation:failed';

const automationFailedEventDataSchema = z.object({ message: z.string() });

export type AutomationFailedEventData = z.infer<typeof automationFailedEventDataSchema>;

/**
 * The event's payload, or null when it is not one. `data` is the JSON text of a
 * live event, or the value a loaded thread's events already decoded.
 */
export function parseAutomationFailedEventData(
  data: string | JsonValue,
): AutomationFailedEventData | null {
  const text = z.string().safeParse(data);
  const parsed = text.success
    ? parseStoredJson(automationFailedEventDataSchema, text.data, AUTOMATION_FAILED_EVENT)
    : parseExternalPayload(automationFailedEventDataSchema, data, AUTOMATION_FAILED_EVENT);
  return parsed.ok ? parsed.value : null;
}
