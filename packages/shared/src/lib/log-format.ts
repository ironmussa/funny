/**
 * Shared log-line formatter used by the file and console transports of both
 * the runtime and the server Winston loggers. Pure function — no winston
 * dependency.
 */
type LogValue = string | number | boolean | null | undefined;

export function formatLogLine(info: Record<string, LogValue>): string {
  const { level, message: rawMessage, timestamp, namespace, service: _service, ...meta } = info;
  const message = String(rawMessage ?? '');
  const ns = namespace ? `[${namespace}]` : '';
  const extra = Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : '';
  return `${timestamp} ${level} ${ns} ${message}${extra}`;
}
