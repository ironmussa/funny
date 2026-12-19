/**
 * The payload of a `board:created` thread event (openspec board-artifacts):
 * the board a thread's agent drew, shown as a card in the conversation where
 * it was created. Parsed where the browser reads the stored event.
 */
import { z } from 'zod';

import { parseExternalPayload, parseStoredJson, type JsonValue } from '../json-validation.js';

const LABEL = 'board:created';

export const BOARD_CREATED_EVENT = 'board:created';

const boardCreatedEventDataSchema = z.object({
  artifactId: z.string().min(1),
  title: z.string(),
});

export type BoardCreatedEventData = z.infer<typeof boardCreatedEventDataSchema>;

/**
 * The event's payload, or null when it is not one. `data` is the JSON text as
 * stored, or the value a loaded thread's events already decoded.
 */
export function parseBoardCreatedEventData(data: string | JsonValue): BoardCreatedEventData | null {
  const text = z.string().safeParse(data);
  const parsed = text.success
    ? parseStoredJson(boardCreatedEventDataSchema, text.data, LABEL)
    : parseExternalPayload(boardCreatedEventDataSchema, data, LABEL);
  return parsed.ok ? parsed.value : null;
}
