import type { ThreadEvent, TurnOutcomeEventData } from '@funny/shared';

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** The outcome an event carries; null for any other event, or for data that cannot be read. */
function outcomeOf(event: ThreadEvent): TurnOutcomeEventData | null {
  if (event.type !== 'turn_outcome') return null;
  try {
    const data: TurnOutcomeEventData | null = isString(event.data)
      ? JSON.parse(event.data)
      : event.data;
    return data?.userMessageId && data.status ? data : null;
  } catch {
    return null;
  }
}

function endedBefore(a: TurnOutcomeEventData, b: TurnOutcomeEventData): boolean {
  return (a.completedAt ?? '') < (b.completedAt ?? '');
}

/**
 * How each user turn's run ended, keyed by user-message id, from persisted
 * `turn_outcome` thread events. Turns without an event (older threads, or the
 * run still in progress) are absent; if a turn has several events the newest wins,
 * whatever the list's order (the server answers newest first, live ones are appended).
 */
export function turnOutcomesFromEvents(
  threadEvents: ThreadEvent[] | undefined,
): Map<string, TurnOutcomeEventData> {
  const map = new Map<string, TurnOutcomeEventData>();
  for (const event of threadEvents ?? []) {
    const outcome = outcomeOf(event);
    if (!outcome) continue;
    const known = map.get(outcome.userMessageId);
    if (!known || !endedBefore(outcome, known)) map.set(outcome.userMessageId, outcome);
  }
  return map;
}
