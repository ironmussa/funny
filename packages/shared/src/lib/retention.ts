/**
 * Machine-wide retention periods (openspec `storage-cleanup`), separate from
 * the per-user worktree cleanup: how long a machine keeps browser captures
 * (the agents' previewable assets: screenshots, browser recordings) and its
 * rotated log files. Set per machine with environment variables; `0` keeps
 * them forever.
 */

/** Days a capture is kept after its last change. */
export const CAPTURE_RETENTION_ENV = 'FUNNY_CAPTURE_RETENTION_DAYS';
export const DEFAULT_CAPTURE_RETENTION_DAYS = 14;

/** Days a browser session's download is kept (openspec `browser-downloads`). */
export const DOWNLOAD_RETENTION_ENV = 'FUNNY_DOWNLOAD_RETENTION_DAYS';
export const DEFAULT_DOWNLOAD_RETENTION_DAYS = 7;

/** Days a rotated log file is kept. */
export const LOG_RETENTION_ENV = 'FUNNY_LOG_RETENTION_DAYS';
export const DEFAULT_LOG_RETENTION_DAYS = 7;

function readDays(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const days = Number(raw);
  return Number.isInteger(days) && days >= 0 && days <= 3650 ? days : fallback;
}

export function captureRetentionDays(
  env: Record<string, string | undefined> = process.env,
): number {
  return readDays(env[CAPTURE_RETENTION_ENV], DEFAULT_CAPTURE_RETENTION_DAYS);
}

export function downloadRetentionDays(
  env: Record<string, string | undefined> = process.env,
): number {
  return readDays(env[DOWNLOAD_RETENTION_ENV], DEFAULT_DOWNLOAD_RETENTION_DAYS);
}

export function logRetentionDays(env: Record<string, string | undefined> = process.env): number {
  return readDays(env[LOG_RETENTION_ENV], DEFAULT_LOG_RETENTION_DAYS);
}

/** `winston-daily-rotate-file`'s `maxFiles`: `null` keeps every file. */
export function logMaxFiles(env: Record<string, string | undefined> = process.env): string | null {
  const days = logRetentionDays(env);
  return days === 0 ? null : `${days}d`;
}
