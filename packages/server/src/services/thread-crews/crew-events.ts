/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Which events of its children an orchestrator is woken for (openspec
 * orchestrator-crew-wake, D3 and D4), from stored rows only. Pure.
 *
 * A child's state is compared with the state key its crew last saw. The wake's
 * text is a server template with thread ids and states: a wake is read as
 * funny's own, so it never carries a title or a word a child wrote.
 */

/** Wakes an orchestrator gets in a row without a message from its owner. */
export const MAX_CREW_WAKES = 50;
/**
 * A runner resumes by itself the threads its restart interrupted: one that is
 * still interrupted after this time was not resumed.
 */
const INTERRUPTED_GRACE_MS = 2 * 60_000;

/** The fields of a thread a crew's wake is decided from. */
export interface CrewThreadState {
  id: string;
  status: string;
  completedAt: string | null;
  archived: boolean;
}

const ENDINGS = {
  completed: 'ended',
  failed: 'failed',
  stopped: 'was stopped',
  interrupted: 'was interrupted',
} as const;
type EndedStatus = keyof typeof ENDINGS;
const isEnded = (status: string): status is EndedStatus => Object.hasOwn(ENDINGS, status);

export interface CrewEvent {
  threadId: string;
  state: EndedStatus | 'waiting';
}

export interface CrewReading {
  events: CrewEvent[];
  /** The state key of every child now. */
  seen: Record<string, string>;
}

/** An interrupted thread its runner may still resume. */
function mayBeResumed(thread: CrewThreadState, now: number): boolean {
  if (thread.status !== 'interrupted' || !thread.completedAt) return false;
  return now - Date.parse(thread.completedAt) < INTERRUPTED_GRACE_MS;
}

/**
 * A child's state as its crew compares it. An ending has the time its turn
 * ended, so a child that ends again after a message is a new event.
 */
function childStateKey(child: CrewThreadState, now: number): string {
  if (child.status === 'waiting') return 'waits';
  if (!isEnded(child.status) || mayBeResumed(child, now)) return 'live';
  return `ended:${child.status}:${child.completedAt ?? ''}`;
}

/**
 * The children whose state changed to an ended or a waiting one since `before`,
 * and every state key now. A child not seen yet is new: it was working. An
 * archived one is noted and is no event.
 */
export function readCrewEvents(
  children: readonly CrewThreadState[],
  before: Readonly<Record<string, string>>,
  now: number,
): CrewReading {
  const events: CrewEvent[] = [];
  const seen: Record<string, string> = {};
  for (const child of children) {
    const key = childStateKey(child, now);
    seen[child.id] = key;
    if (key === 'live' || key === before[child.id] || child.archived) continue;
    events.push({
      threadId: child.id,
      state: isEnded(child.status) ? child.status : 'waiting',
    });
  }
  return { events, seen };
}

/**
 * Whether the orchestrator takes a wake now. Not while it works or waits for
 * its owner, and not after its owner stopped it: a wake would undo the stop.
 */
export function takesCrewWake(orchestrator: CrewThreadState, now: number): boolean {
  if (orchestrator.archived || mayBeResumed(orchestrator, now)) return false;
  return isEnded(orchestrator.status) && orchestrator.status !== 'stopped';
}

const describe = (event: CrewEvent): string =>
  event.state === 'waiting' ? 'waits for a person' : ENDINGS[event.state];

/** The follow-up a wake delivers. */
export function crewWakeText(events: readonly CrewEvent[], wakesLeft: number): string {
  const lines = [
    `${events.length} event(s) on the threads you started:`,
    ...events.map(
      (event) =>
        `- [${event.threadId}](/threads?thread=${encodeURIComponent(event.threadId)}): ${describe(event)}`,
    ),
    'Read a thread with funny_read_thread before acting: an ended turn is not proof that its task is done.',
  ];
  if (events.some((event) => event.state === 'waiting')) {
    lines.push('What a thread asks a person is for your owner to answer, in that thread.');
  }
  if (wakesLeft <= 0) {
    lines.push(
      `This is the last of ${MAX_CREW_WAKES} wakes in a row: no more come until your owner writes here. Tell them where the work stands.`,
    );
  }
  return lines.join('\n');
}
