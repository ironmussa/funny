/**
 * How much of a live picture a panel asks its runner for: the Browser panel's
 * page, the Desktop panel's screen and the Device panel's Android screen share
 * this one choice. What each level means in pixels, frames per second and
 * bitrate is the runner's (`runtime/services/stream-profiles.ts`).
 *
 * - `auto`: enough for the panel as it is usually shown.
 * - `high`: sharper and smoother, several times the data.
 * - `saver`: smaller and coarser, for a slow or metered connection.
 */
export const STREAM_QUALITIES = ['auto', 'high', 'saver'] as const;

export type StreamQuality = (typeof STREAM_QUALITIES)[number];

export const DEFAULT_STREAM_QUALITY: StreamQuality = 'auto';

/** The level a stored or received text names, or null when it names none. */
export function parseStreamQuality(value: string | null | undefined): StreamQuality | null {
  return STREAM_QUALITIES.find((quality) => quality === value) ?? null;
}
