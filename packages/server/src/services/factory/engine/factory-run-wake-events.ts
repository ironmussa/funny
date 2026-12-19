/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Which run events a subscribed thread is woken for (openspec
 * project-orchestrator-tools, D7), from stored rows only. Pure.
 *
 * A run's state is compared with the state key the subscription last saw
 * (`factory_runs` keeps no time of a state change): a run that ended or began
 * to wait for a person since then is an event. A gate opened and a finding
 * reported are events by their time, after the subscription's cursor. The
 * wake's text is a server template: run ids, issue numbers, states and kinds,
 * never text written outside funny.
 */
import type { FactoryRunState } from '@funny/shared/contracts/factory';
import { factoryRunPhase } from '@funny/shared/contracts/factory-run-vocabulary';

export type RunWakeEvent =
  | { kind: 'ended'; runId: string; issueNumber: number | null; state: FactoryRunState }
  | { kind: 'waits'; runId: string; issueNumber: number | null; state: FactoryRunState }
  | { kind: 'gate'; runId: string; issueNumber: number | null; stepId: string }
  | {
      kind: 'finding';
      runId: string;
      issueNumber: number | null;
      findingId: string;
      findingKind: string;
    };

export interface WakeInputs {
  runs: ReadonlyArray<{ id: string; issueNumber: number | null; state: FactoryRunState }>;
  /** The runs the subscription covers, or null for every run. */
  runIds: readonly string[] | null;
  seen: Readonly<Record<string, string>>;
  cursor: string;
  gates: ReadonlyArray<{ runId: string; stepId: string; openedAt: string }>;
  findings: ReadonlyArray<{ id: string; runId: string; kind: string; createdAt: string }>;
}

export interface WakeReading {
  events: RunWakeEvent[];
  /** The state key of every covered run now. */
  seen: Record<string, string>;
  /** The latest time of a gate or finding event, or the old cursor. */
  cursor: string;
}

/** A run's state as a wake compares it: `live`, `waits:<state>` or `ended:<state>`. */
export function runStateKey(state: FactoryRunState): string {
  const phase = factoryRunPhase(state);
  if (phase === 'ended') return `ended:${state}`;
  if (phase === 'parked') return `waits:${state}`;
  return 'live';
}

/** The covered runs whose state key changed to an ended or parked one, and every key now. */
function stateEvents(runs: WakeInputs['runs'], before: WakeInputs['seen']) {
  const events: RunWakeEvent[] = [];
  const seen: Record<string, string> = {};
  for (const run of runs) {
    const key = runStateKey(run.state);
    seen[run.id] = key;
    if (key === before[run.id] || key === 'live') continue;
    events.push({
      kind: key.startsWith('ended:') ? 'ended' : 'waits',
      runId: run.id,
      issueNumber: run.issueNumber,
      state: run.state,
    });
  }
  return { events, seen };
}

/** The items of covered runs after the cursor, as events, with the latest time among them. */
function timedEvents<T extends { runId: string }>(
  items: readonly T[],
  timeOf: (item: T) => string,
  issueOf: ReadonlyMap<string, number | null>,
  cursor: string,
  toEvent: (item: T, issueNumber: number | null) => RunWakeEvent,
) {
  const fresh = items.filter((item) => issueOf.has(item.runId) && timeOf(item) > cursor);
  const latest = fresh.reduce((max, item) => (timeOf(item) > max ? timeOf(item) : max), cursor);
  return {
    events: fresh.map((item) => toEvent(item, issueOf.get(item.runId) ?? null)),
    latest,
  };
}

/** The events after what the subscription saw, and what it sees now. */
export function readRunWakeEvents(inputs: WakeInputs): WakeReading {
  const covered = inputs.runIds ? new Set(inputs.runIds) : null;
  const runs = inputs.runs.filter((run) => !covered || covered.has(run.id));
  const issueOf = new Map(runs.map((run) => [run.id, run.issueNumber]));
  const states = stateEvents(runs, inputs.seen);
  const gates = timedEvents(
    inputs.gates,
    (g) => g.openedAt,
    issueOf,
    inputs.cursor,
    (g, issue) => ({
      kind: 'gate',
      runId: g.runId,
      issueNumber: issue,
      stepId: g.stepId,
    }),
  );
  const findings = timedEvents(
    inputs.findings,
    (f) => f.createdAt,
    issueOf,
    inputs.cursor,
    (f, issue) => ({
      kind: 'finding',
      runId: f.runId,
      issueNumber: issue,
      findingId: f.id,
      findingKind: f.kind,
    }),
  );
  return {
    events: [...states.events, ...gates.events, ...findings.events],
    seen: states.seen,
    cursor: gates.latest > findings.latest ? gates.latest : findings.latest,
  };
}

const subjectOf = (event: RunWakeEvent): string =>
  `run ${event.runId}${event.issueNumber === null ? '' : ` (#${event.issueNumber})`}`;

function describeEvent(event: RunWakeEvent): string {
  switch (event.kind) {
    case 'ended':
      return `${subjectOf(event)}: ended, ${event.state}`;
    case 'waits':
      return `${subjectOf(event)}: waits for a person (${event.state})`;
    case 'gate':
      return `${subjectOf(event)}: gate ${event.stepId} opened; only a member answers it, on the factory board`;
    case 'finding':
      return `${subjectOf(event)}: its implementing agent reported a ${event.findingKind} finding (${event.findingId})`;
  }
}

/** The follow-up a wake delivers. `ending` says why the subscription ends with it. */
export function wakeText(
  events: readonly RunWakeEvent[],
  wakesLeft: number,
  ending: 'expired' | 'last-wake' | null,
): string {
  const lines =
    events.length > 0
      ? [
          `${events.length} event(s) on the factory runs you follow:`,
          ...events.map((e) => `• ${describeEvent(e)}`),
        ]
      : ['No new event on the factory runs you follow.'];
  lines.push('Read a run in detail with funny_factory_run before acting.');
  if (ending === 'expired') {
    lines.push(
      'Your subscription reached its lifetime and ended. Subscribe again with funny_factory_subscribe to keep being woken.',
    );
  } else if (ending === 'last-wake') {
    lines.push(
      'That was the last wake of your subscription. Subscribe again with funny_factory_subscribe to keep being woken.',
    );
  } else {
    lines.push(`Wakes left on this subscription: ${wakesLeft}.`);
  }
  return lines.join('\n');
}
