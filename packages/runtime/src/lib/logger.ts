/**
 * @domain subdomain: Shared Kernel
 * @domain type: adapter
 * @domain layer: infrastructure
 */

import { mkdirSync } from 'fs';
import { resolve } from 'path';

import { AbbacchioWinstonTransport } from '@abbacchio/transport';
import 'winston-daily-rotate-file';
import { formatLogLine } from '@funny/shared/lib/log-format';
import { processVersion } from '@funny/shared/lib/process-version';
import { logMaxFiles } from '@funny/shared/lib/retention';
import { getTelemetryIdentity, isTestProcess } from '@funny/shared/lib/telemetry-identity';
import { activeTrace } from '@funny/shared/lib/trace-context';
import winston from 'winston';

import { DATA_DIR } from './data-dir.js';
import { getTelemetryConfig } from './telemetry-config.js';
import { getThreadTrace } from './thread-trace.js';
import { isString } from './value-guards.js';

const isDev = process.env.NODE_ENV !== 'production';

const logDir = resolve(DATA_DIR, 'logs');
mkdirSync(logDir, { recursive: true });

const cfg = getTelemetryConfig();

const telemetryTransport = new AbbacchioWinstonTransport({
  endpoint: cfg.endpoint,
  serviceName: cfg.serverServiceName,
  enabled: cfg.enabled,
  ...getTelemetryIdentity('funny-runtime', processVersion),
});

export const traceFormat = winston.format((info) => {
  const { threadId } = info;
  const trace = activeTrace() ?? (isString(threadId) ? getThreadTrace(threadId) : undefined);
  return trace ? { ...info, ...trace } : info;
});
telemetryTransport.format = traceFormat();

// SAFETY: Winston's TransformableInfo carries the same keys formatLogLine reads.
const logPrintf = winston.format.printf((info) => formatLogLine(info as Record<string, string>));

export const log = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
  ),
  defaultMeta: { service: cfg.serverServiceName },
  transports: [
    telemetryTransport,
    ...(isTestProcess()
      ? []
      : [
          new winston.transports.DailyRotateFile({
            dirname: logDir,
            filename: 'server-%DATE%.log',
            datePattern: 'YYYY-MM-DD',
            maxFiles: logMaxFiles() ?? undefined,
            format: winston.format.combine(winston.format.timestamp(), logPrintf),
          }),
        ]),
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
