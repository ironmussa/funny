/**
 * How another thread's follow-up queue reads as text, for `funny_read_thread`:
 * the messages that wait for its agent, in the order they leave. Pure.
 */
import { countStoredImages, queuedOrigin } from '@funny/shared/queued-message';
import { z } from 'zod';

import { byteLength, firstBytes, formatSize } from './thread-transcript.js';

/** Bytes of the listed messages, all together. */
const MAX_QUEUE_BYTES = 6 * 1024;
/** Bytes of a message's text shown even when many share the space. */
const MIN_TEXT_BYTES = 120;

/** A stored queue row, as far as it is shown (it crosses the data channel). */
const queueRowSchema = z.object({
  id: z.string(),
  content: z.string(),
  createdAt: z.string(),
  images: z.string().nullish(),
  threadMessage: z.string().nullish(),
  origin: z.string().nullish(),
});
export const queueRowsSchema = z.array(queueRowSchema);
export type QueueRow = z.infer<typeof queueRowSchema>;

function queuedBy(row: QueueRow): string {
  const { origin, fromThreadId } = queuedOrigin(row);
  if (origin === 'thread') return fromThreadId ? `thread:${fromThreadId}` : 'another thread';
  if (origin === 'factory') return 'the issue factory';
  return origin === 'wake' ? 'funny (a wake for the agent)' : 'a person';
}

/** "1 image", "3 images". */
export function imageCountText(count: number): string {
  return `${count} image${count === 1 ? '' : 's'}`;
}

/** One queued message in about `maxBytes`; at least `MIN_TEXT_BYTES` of its text. */
function describeRow(row: QueueRow, maxBytes: number): string {
  const images = countStoredImages(row.images);
  const text = row.content.trim().replace(/\n/g, '\n  ');
  const facts = [`queued by ${queuedBy(row)}`, row.createdAt, images && imageCountText(images)];
  const head = `- ${row.id} (${facts.filter(Boolean).join(', ')}`;
  const cutNote = `, TRUNCATED: ${formatSize(byteLength(row.content))} in all`;
  const room = Math.max(MIN_TEXT_BYTES, maxBytes - byteLength(head) - cutNote.length - 10);
  const shown = firstBytes(text, room);
  return shown === text ? `${head}):\n  ${text}` : `${head}${cutNote}):\n  ${shown}…`;
}

/** The queue's part of the answer; empty when nothing is queued. */
export function describeQueue(rows: QueueRow[], paused: boolean): string {
  if (rows.length === 0) return '';
  const blocks: string[] = [];
  let left = MAX_QUEUE_BYTES;
  for (const [index, row] of rows.entries()) {
    // What a short message leaves goes to the ones after it.
    const block = describeRow(row, Math.floor(left / (rows.length - index)));
    left -= byteLength(block) + 1;
    if (left < 0) break;
    blocks.push(block);
  }
  const state = paused ? ' (the queue is PAUSED: they wait until the owner resumes it)' : '';
  const omitted = rows.length - blocks.length;
  return [
    `queued messages, not sent to the agent yet: ${rows.length}${state}`,
    ...blocks,
    ...(omitted > 0 ? [`(${omitted} more not listed)`] : []),
  ].join('\n');
}
