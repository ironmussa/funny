/**
 * Shared telemetry helpers — metric, histogram, span and randomHex — that
 * work with any client satisfying {@link TelemetryClient}. The runtime and
 * server each create their own `AbbacchioClient` and pass it to
 * {@link createTelemetryHelpers}; this module never imports `@abbacchio/transport`.
 */

import { activeTrace } from './trace-context.js';

export type TelemetryAttributeValue = string | number | boolean | null | undefined;
export type TelemetryAttributes = Record<string, TelemetryAttributeValue>;

export interface SpanRecord {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes?: Record<string, TelemetryAttributeValue>;
  status?: { code: number; message?: string };
}

export interface TelemetryClient {
  addMetric(metric: {
    name: string;
    value: number;
    type: 'sum' | 'gauge';
    unit: string;
    attributes?: Record<string, TelemetryAttributeValue>;
  }): void;
  addHistogram(record: {
    name: string;
    value: number;
    unit: string;
    attributes?: Record<string, TelemetryAttributeValue>;
  }): void;
  addSpan(span: SpanRecord): void;
}

export interface SpanHandle {
  traceId: string;
  spanId: string;
  name: string;
  attributes: TelemetryAttributes;
  durationMs: number;
  end: (status?: 'ok' | 'error', errorMsg?: string) => void;
}

export function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface TelemetryHelpers {
  metric: (
    name: string,
    value: number,
    opts: { unit: string; type?: 'sum' | 'gauge'; attributes?: TelemetryAttributes },
  ) => void;
  recordHistogram: (
    name: string,
    value: number,
    opts: { unit: string; attributes?: TelemetryAttributes },
  ) => void;
  startSpan: (
    name: string,
    opts?: { traceId?: string; parentSpanId?: string; attributes?: TelemetryAttributes },
  ) => SpanHandle;
}

// fallow-ignore-next-line complexity -- moved from runtime/server, not new
function buildStartSpan(client: TelemetryClient) {
  return function startSpan(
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
        client.addSpan({
          traceId,
          spanId,
          parentSpanId,
          name: handle.name,
          startTimeUnixNano: String(startTime * 1_000_000),
          endTimeUnixNano: String(endTime * 1_000_000),
          attributes: { ...handle.attributes, 'duration.ms': handle.durationMs },
          status: status === 'error' ? { code: 2, message: errorMsg } : { code: 1 },
        });
      },
    };
    return handle;
  };
}

export function createTelemetryHelpers(client: TelemetryClient): TelemetryHelpers {
  return {
    metric(name, value, opts) {
      client.addMetric({
        name,
        value,
        type: opts.type ?? 'sum',
        unit: opts.unit,
        attributes: opts.attributes,
      });
    },
    recordHistogram(name, value, opts) {
      client.addHistogram({ name, value, unit: opts.unit, attributes: opts.attributes });
    },
    startSpan: buildStartSpan(client),
  };
}
