/**
 * Server telemetry — metrics and traces via Abbacchio OTLP.
 *
 * Mirrors the runtime telemetry module but uses service name `funny-server`,
 * so server-side spans/metrics show up under their own channel in Abbacchio.
 *
 * Enable by setting OTLP_ENDPOINT (e.g. http://localhost:4000).
 */

import { createClient, type AbbacchioClient, type SpanRecord } from '@abbacchio/transport';
import { processVersion } from '@funny/shared/lib/process-version';
import {
  getTelemetryIdentity,
  isTelemetryExportEnabled,
  telemetryChannel,
} from '@funny/shared/lib/telemetry-identity';
import { activeTrace } from '@funny/shared/lib/trace-context';

const SERVICE_NAME = telemetryChannel('funny-server', process.env.FUNNY_INSTANCE);
const endpoint = process.env.OTLP_ENDPOINT || 'http://localhost:4000';
const enabled = isTelemetryExportEnabled();

export const telemetry: AbbacchioClient = createClient({
  ...getTelemetryIdentity('funny-server', processVersion),
  endpoint,
  serviceName: SERVICE_NAME,
  enabled,
  batchSize: 5,
  interval: 2000,
});

/**
 * A metric or span attribute value. The transport exports strings, numbers and
 * booleans as such, drops `null` / `undefined`, and stringifies anything else.
 */
export type TelemetryAttributeValue = string | number | boolean | null | undefined;

/** Attributes of a metric data point or a span. */
export type TelemetryAttributes = Record<string, TelemetryAttributeValue>;

/** Record a metric (counter or gauge). Every metric must declare its unit. */
export function metric(
  name: string,
  value: number,
  opts: { unit: string; type?: 'sum' | 'gauge'; attributes?: TelemetryAttributes },
) {
  telemetry.addMetric({
    name,
    value,
    type: opts.type ?? 'sum',
    unit: opts.unit,
    attributes: opts.attributes,
  });
}

/** Record a histogram data point */
export function recordHistogram(
  name: string,
  value: number,
  opts?: { unit?: string; attributes?: TelemetryAttributes },
): void {
  telemetry.addHistogram({
    name,
    value,
    unit: opts?.unit,
    attributes: opts?.attributes,
  });
}

function randomHex(bytes: number): string {
  let out = '';
  for (let i = 0; i < bytes; i++) {
    out += Math.floor(Math.random() * 256)
      .toString(16)
      .padStart(2, '0');
  }
  return out;
}

export interface SpanHandle {
  traceId: string;
  spanId: string;
  name: string;
  attributes: TelemetryAttributes;
  durationMs: number;
  end: (status?: 'ok' | 'error', errorMsg?: string) => void;
}

/**
 * Start a trace span — returns a handle whose name/attributes can be updated before end().
 * With no `traceId`, it is a child of the operation it runs in (the request being served).
 */
export function startSpan(
  name: string,
  opts?: { traceId?: string; parentSpanId?: string; attributes?: TelemetryAttributes },
): SpanHandle {
  const active = opts?.traceId ? undefined : activeTrace();
  const traceId = opts?.traceId ?? active?.traceId ?? randomHex(16);
  const parentSpanId = opts?.parentSpanId ?? active?.spanId;
  const spanId = randomHex(8);
  const startTime = Date.now();

  const handle: SpanHandle = {
    traceId,
    spanId,
    name,
    attributes: { ...opts?.attributes },
    durationMs: 0,
    end(status?: 'ok' | 'error', errorMsg?: string) {
      const endTime = Date.now();
      handle.durationMs = endTime - startTime;
      const span: SpanRecord = {
        traceId,
        spanId,
        parentSpanId,
        name: handle.name,
        startTimeUnixNano: String(startTime * 1_000_000),
        endTimeUnixNano: String(endTime * 1_000_000),
        attributes: {
          ...handle.attributes,
          'duration.ms': handle.durationMs,
        },
        status: status === 'error' ? { code: 2, message: errorMsg } : { code: 1 },
      };
      telemetry.addSpan(span);
    },
  };
  return handle;
}
