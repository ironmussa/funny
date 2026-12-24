/**
 * @domain subdomain: Shared Kernel
 * @domain type: adapter
 * @domain layer: infrastructure
 */

import { mkdirSync } from 'fs';
import { resolve } from 'path';

import { AbbacchioWinstonTransport } from '@abbacchio/transport';
import 'winston-daily-rotate-file';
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

// Ensure log directory exists
const logDir = resolve(DATA_DIR, 'logs');
mkdirSync(logDir, { recursive: true });

const cfg = getTelemetryConfig();

const telemetryTransport = new AbbacchioWinstonTransport({
  endpoint: cfg.endpoint,
  serviceName: cfg.serverServiceName,
  enabled: cfg.enabled,
  ...getTelemetryIdentity('funny-runtime', processVersion),
});

/**
 * Links a log to the request it was written in or, outside of one, to the run
 * of its thread's agent. Only on the Abbacchio transport: the console and the
 * files stay readable.
 */
export const traceFormat = winston.format((info) => {
  const { threadId } = info;
  const trace = activeTrace() ?? (isString(threadId) ? getThreadTrace(threadId) : undefined);
  return trace ? { ...info, ...trace } : info;
});
telemetryTransport.format = traceFormat();

export const log = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
  ),
  defaultMeta: { service: cfg.serverServiceName },
  transports: [
    telemetryTransport,
    // Persist logs to ~/.funny/logs/server-YYYY-MM-DD.log (rotated daily, FUNNY_LOG_RETENTION_DAYS kept, 7 by default)
    ...(isTestProcess()
      ? []
      : [
          new winston.transports.DailyRotateFile({
            dirname: logDir,
            filename: 'server-%DATE%.log',
            datePattern: 'YYYY-MM-DD',
            // FUNNY_LOG_RETENTION_DAYS, per machine (storage-cleanup); 0 keeps every file.
            maxFiles: logMaxFiles() ?? undefined,
            format: winston.format.combine(
              winston.format.timestamp(),
              winston.format.printf(({ level, message, timestamp, namespace, ...meta }) => {
                const ns = namespace ? `[${namespace}]` : '';
                const extra =
                  Object.keys(meta).length > 1
                    ? ' ' +
                      JSON.stringify(
                        Object.fromEntries(Object.entries(meta).filter(([k]) => k !== 'service')),
                      )
                    : '';
                return `${timestamp} ${level} ${ns} ${message}${extra}`;
              }),
            ),
          }),
        ]),
    ...(isDev
      ? [
          new winston.transports.Console({
            format: winston.format.combine(
              winston.format.colorize(),
              winston.format.printf(({ level, message, timestamp, namespace, ...meta }) => {
                const ns = namespace ? `[${namespace}]` : '';
                const extra =
                  Object.keys(meta).length > 1 // 1 = service
                    ? ' ' +
                      JSON.stringify(
                        Object.fromEntries(Object.entries(meta).filter(([k]) => k !== 'service')),
                      )
                    : '';
                return `${timestamp} ${level} ${ns} ${message}${extra}`;
              }),
            ),
          }),
        ]
      : [
          new winston.transports.Console({
            format: winston.format.combine(winston.format.timestamp(), winston.format.json()),
          }),
        ]),
  ],
});
