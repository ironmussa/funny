import { log } from '../../lib/logger.js';
import { metric, recordHistogram } from '../../lib/telemetry.js';

export type RunnerGrpcObservationEvent =
  | 'stream-opened'
  | 'stream-closed'
  | 'stream-rejected'
  | 'session-activated'
  | 'session-replaced'
  | 'heartbeat-expired'
  | 'operation-completed'
  | 'operation-failed'
  | 'event-receipt'
  | 'event-gap';

export interface RunnerGrpcObservation {
  event: RunnerGrpcObservationEvent;
  streamClass: 'control' | 'operations' | 'events' | 'tunnel' | 'terminal';
  status: string;
  runnerId?: string;
  correlationId?: string;
  protocolVersion?: string;
  sessionEpoch?: bigint | string;
  reconnectReason?: string;
  queueDepth?: number;
  gapSize?: number;
  latencyMs?: number;
  streamDurationMs?: number;
}

/**
 * Events that happen once per operation or agent event, thousands an hour on a
 * busy runner. A successful one is a debug log: the `runner.grpc.transport.events`
 * metric already counts every one, and at `info` they were over 99 % of the
 * server's log volume. A failed one is still a warning.
 *
 * Their metrics are sent as totals too (`PerMessageTotals`): one point per
 * message was over a third of every metric point stored.
 */
const PER_MESSAGE_EVENTS: ReadonlySet<RunnerGrpcObservationEvent> = new Set([
  'operation-completed',
  'event-receipt',
]);

/**
 * Emits only an explicit transport-health allowlist. Callers cannot attach
 * metadata, credentials, request fields, or payload bodies to these signals.
 */
export function observeRunnerGrpc(observation: RunnerGrpcObservation): void {
  const metricAttributes = {
    protocolVersion: observation.protocolVersion ?? 'runner.v2',
    streamClass: observation.streamClass,
    event: observation.event,
    status: observation.status,
  };
  if (observation.status === 'ok' && PER_MESSAGE_EVENTS.has(observation.event)) {
    perMessage.add(observation, metricAttributes);
  } else {
    recordObservationMetrics(observation, metricAttributes);
  }
  logObservation(observation, {
    namespace: 'runner-grpc',
    ...metricAttributes,
    runnerId: observation.runnerId,
    correlationId: observation.correlationId,
    sessionEpoch:
      observation.sessionEpoch !== undefined ? String(observation.sessionEpoch) : undefined,
    reconnectReason: observation.reconnectReason,
    queueDepth: observation.queueDepth,
    gapSize: observation.gapSize,
    latencyMs: observation.latencyMs,
    streamDurationMs: observation.streamDurationMs,
  });
}

type ObservationMetricAttributes = Record<
  'protocolVersion' | 'streamClass' | 'event' | 'status',
  string
>;

/** How often the totals of per-message events are sent. */
const TOTALS_INTERVAL_MS = 10_000;
/** Messages of one kind after which the totals are sent early, to bound the kept latencies. */
const TOTALS_MAX_MESSAGES = 1_000;

interface MessageTotals {
  attributes: ObservationMetricAttributes;
  messages: number;
  maxQueueDepth: number | undefined;
  latencies: number[];
}

/**
 * The successful per-message events since the last send, by kind: one count, the
 * deepest queue, and every latency, which the telemetry client joins in one
 * histogram point.
 */
class PerMessageTotals {
  private readonly totals = new Map<string, MessageTotals>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  add(observation: RunnerGrpcObservation, attributes: ObservationMetricAttributes): void {
    const key = Object.values(attributes).join('\0');
    let total = this.totals.get(key);
    if (!total) {
      total = { attributes, messages: 0, maxQueueDepth: undefined, latencies: [] };
      this.totals.set(key, total);
    }
    total.messages += 1;
    if (observation.queueDepth !== undefined) {
      total.maxQueueDepth = Math.max(total.maxQueueDepth ?? 0, observation.queueDepth);
    }
    if (observation.latencyMs !== undefined) total.latencies.push(observation.latencyMs);
    if (total.messages >= TOTALS_MAX_MESSAGES) this.send();
    else this.arm();
  }

  send(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const { attributes, messages, maxQueueDepth, latencies } of this.totals.values()) {
      countMessages(messages, attributes);
      if (maxQueueDepth !== undefined) recordQueueDepth(maxQueueDepth, attributes);
      for (const latency of latencies) recordLatency(latency, attributes);
    }
    this.totals.clear();
  }

  private arm(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => this.send(), TOTALS_INTERVAL_MS);
    this.timer.unref?.();
  }
}

const perMessage = new PerMessageTotals();

/** Send the totals that wait for their interval, e.g. when the server stops. */
export function sendRunnerGrpcTotals(): void {
  perMessage.send();
}

function countMessages(messages: number, attributes: ObservationMetricAttributes): void {
  metric('runner.grpc.transport.events', messages, { unit: '1', attributes });
}

function recordQueueDepth(depth: number, attributes: ObservationMetricAttributes): void {
  metric('runner.grpc.queue.depth', depth, { type: 'gauge', unit: '1', attributes });
}

function recordLatency(latencyMs: number, attributes: ObservationMetricAttributes): void {
  recordHistogram('runner.grpc.latency', latencyMs, { unit: 'ms', attributes });
}

function recordObservationMetrics(
  observation: RunnerGrpcObservation,
  metricAttributes: ObservationMetricAttributes,
): void {
  countMessages(1, metricAttributes);
  if (observation.queueDepth !== undefined) {
    recordQueueDepth(observation.queueDepth, metricAttributes);
  }
  if (observation.gapSize !== undefined) {
    recordHistogram('runner.grpc.gap.size', observation.gapSize, {
      unit: '1',
      attributes: metricAttributes,
    });
  }
  if (observation.latencyMs !== undefined) {
    recordLatency(observation.latencyMs, metricAttributes);
  }
  if (observation.streamDurationMs !== undefined) {
    recordHistogram('runner.grpc.stream.duration', observation.streamDurationMs, {
      unit: 'ms',
      attributes: metricAttributes,
    });
  }
}

/** A failure is a warning; a success is debug for per-message events, info otherwise. */
function logObservation(
  observation: RunnerGrpcObservation,
  logAttributes: Record<string, string | number | undefined>,
): void {
  if (observation.status !== 'ok') log.warn('Runner gRPC transport observation', logAttributes);
  else if (PER_MESSAGE_EVENTS.has(observation.event)) {
    log.debug('Runner gRPC transport observation', logAttributes);
  } else log.info('Runner gRPC transport observation', logAttributes);
}
