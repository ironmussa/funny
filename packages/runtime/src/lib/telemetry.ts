/**
 * @domain subdomain: Shared Kernel
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * Telemetry helpers for funny-runtime — metrics and traces via Abbacchio OTLP.
 * Logs continue to go through Winston (logger.ts). This module adds metrics/traces.
 *
 * Enable by setting OTLP_ENDPOINT (e.g. http://localhost:4000).
 */

import { createClient } from '@abbacchio/transport';
import { processVersion } from '@funny/shared/lib/process-version';
import { createTelemetryHelpers } from '@funny/shared/lib/telemetry-helpers';
import { getTelemetryIdentity } from '@funny/shared/lib/telemetry-identity';

import { getTelemetryConfig } from './telemetry-config.js';

export type { SpanHandle, TelemetryAttributes } from '@funny/shared/lib/telemetry-helpers';

const cfg = getTelemetryConfig();

const telemetry = createClient({
  ...getTelemetryIdentity('funny-runtime', processVersion),
  endpoint: cfg.endpoint,
  serviceName: cfg.serverServiceName,
  enabled: cfg.enabled,
  batchSize: 5,
  interval: 2000,
});

const helpers = createTelemetryHelpers(telemetry);

export const metric = helpers.metric;
export const recordHistogram = helpers.recordHistogram;
export const startSpan = helpers.startSpan;

export { clearThreadTrace, getThreadTrace, setThreadTrace } from './thread-trace.js';
