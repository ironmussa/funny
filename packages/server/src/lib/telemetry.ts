/**
 * Server telemetry — metrics and traces via Abbacchio OTLP.
 *
 * Uses service name `funny-server`, so server-side spans/metrics show up under
 * their own channel in Abbacchio.
 *
 * Enable by setting OTLP_ENDPOINT (e.g. http://localhost:4000).
 */

import { createClient, type AbbacchioClient } from '@abbacchio/transport';
import { processVersion } from '@funny/shared/lib/process-version';
import { createTelemetryHelpers } from '@funny/shared/lib/telemetry-helpers';
import {
  getTelemetryIdentity,
  isTelemetryExportEnabled,
  telemetryChannel,
} from '@funny/shared/lib/telemetry-identity';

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

const helpers = createTelemetryHelpers(telemetry);

export const metric = helpers.metric;
export const recordHistogram = helpers.recordHistogram;
export const startSpan = helpers.startSpan;
