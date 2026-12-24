/**
 * Server logger — Winston with Abbacchio OTLP transport + console, and daily
 * file rotation once the host attaches it (`attachFileLogTransport`).
 *
 * Mirrors the runtime logger pattern so server logs also appear in Abbacchio
 * under the service name "funny-server". Importing this module touches no
 * filesystem; the Bun host attaches the file transport at boot.
 */

import { mkdirSync } from 'fs';
import { resolve } from 'path';

import { AbbacchioWinstonTransport } from '@abbacchio/transport';
import 'winston-daily-rotate-file';
import { formatLogLine } from '@funny/shared/lib/log-format';
import { processVersion } from '@funny/shared/lib/process-version';
import { logMaxFiles } from '@funny/shared/lib/retention';
import {
  getTelemetryIdentity,
  isTelemetryExportEnabled,
  isTestProcess,
  telemetryChannel,
} from '@funny/shared/lib/telemetry-identity';
import { activeTrace } from '@funny/shared/lib/trace-context';
import winston from 'winston';

import { ensureDataDir } from './data-dir.js';

const isDev = process.env.NODE_ENV !== 'production';
const SERVICE_NAME = telemetryChannel('funny-server', process.env.FUNNY_INSTANCE);

const endpoint = process.env.OTLP_ENDPOINT || 'http://localhost:4000';
const otlpEnabled = isTelemetryExportEnabled();

const telemetryTransport = new AbbacchioWinstonTransport({
  endpoint,
  serviceName: SERVICE_NAME,
  enabled: otlpEnabled,
  ...getTelemetryIdentity('funny-server', processVersion),
});

export const traceFormat = winston.format((info) => ({ ...info, ...activeTrace() }));
telemetryTransport.format = traceFormat();

// SAFETY: Winston's TransformableInfo carries the same keys formatLogLine reads.
const logPrintf = winston.format.printf((info) => formatLogLine(info as Record<string, string>));

export const log = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
  ),
  defaultMeta: { service: SERVICE_NAME },
  transports: [
    telemetryTransport,
    ...(isDev
      ? [
          new winston.transports.Console({
            format: winston.format.combine(winston.format.colorize(), logPrintf),
          }),
        ]
      : [
          new winston.transports.Console({
            format: winston.format.combine(winston.format.timestamp(), winston.format.json()),
          }),
        ]),
  ],
});

let fileTransportAttached = false;

export function attachFileLogTransport(): string | null {
  if (isTestProcess() || fileTransportAttached) return null;
  const dir = resolve(ensureDataDir(), 'logs');
  mkdirSync(dir, { recursive: true });
  log.add(
    new winston.transports.DailyRotateFile({
      dirname: dir,
      filename: 'server-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      maxFiles: logMaxFiles() ?? undefined,
      format: winston.format.combine(winston.format.timestamp(), logPrintf),
    }),
  );
  fileTransportAttached = true;
  return dir;
}
