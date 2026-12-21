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
  receiptLag?: number;
  gapSize?: number;
  latencyMs?: number;
  streamDurationMs?: number;
}

/**
 * Events that happen once per operation or agent event, thousands an hour on a
 * busy runner. A successful one is a debug log: the `runner.grpc.transport.events`
 * metric already counts every one, and at `info` they were over 99 % of the
 * server's log volume. A failed one is still a warning.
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
  recordObservationMetrics(observation, metricAttributes);
  logObservation(observation, {
    namespace: 'runner-grpc',
    ...metricAttributes,
    runnerId: observation.runnerId,
    correlationId: observation.correlationId,
    sessionEpoch:
      observation.sessionEpoch !== undefined ? String(observation.sessionEpoch) : undefined,
    reconnectReason: observation.reconnectReason,
    queueDepth: observation.queueDepth,
    receiptLag: observation.receiptLag,
    gapSize: observation.gapSize,
    latencyMs: observation.latencyMs,
    streamDurationMs: observation.streamDurationMs,
  });
}

type ObservationMetricAttributes = Record<
  'protocolVersion' | 'streamClass' | 'event' | 'status',
  string
>;

function recordObservationMetrics(
  observation: RunnerGrpcObservation,
  metricAttributes: ObservationMetricAttributes,
): void {
  metric('runner.grpc.transport.events', 1, { unit: '1', attributes: metricAttributes });
  if (observation.queueDepth !== undefined) {
    metric('runner.grpc.queue.depth', observation.queueDepth, {
      type: 'gauge',
      unit: '1',
      attributes: metricAttributes,
    });
  }
  if (observation.receiptLag !== undefined) {
    metric('runner.grpc.receipt.lag', observation.receiptLag, {
      type: 'gauge',
      unit: 'ms',
      attributes: metricAttributes,
    });
  }
  if (observation.gapSize !== undefined) {
    recordHistogram('runner.grpc.gap.size', observation.gapSize, {
      unit: '1',
      attributes: metricAttributes,
    });
  }
  if (observation.latencyMs !== undefined) {
    recordHistogram('runner.grpc.latency', observation.latencyMs, {
      unit: 'ms',
      attributes: metricAttributes,
    });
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
