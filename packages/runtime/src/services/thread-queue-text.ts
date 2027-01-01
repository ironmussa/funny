/**
 * How another thread's follow-up queue reads as text, for `funny_read_thread`:
 * the messages that wait for its agent, in the order they leave. Pure.
 */
import { countStoredImages, queuedOrigin } from '@funny/shared/queued-message';
import { z } from 'zod';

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
  if (origin === 'crew') return 'funny (events of the threads it started)';
  return origin === 'wake' ? 'funny (a wake for the agent)' : 'a person';
}

/** "1 image", "3 images". */
export function imageCountText(count: number): string {
  return `${count} image${count === 1 ? '' : 's'}`;
}

function describeRow(row: QueueRow): string {
  const images = countStoredImages(row.images);
  const facts = [`queued by ${queuedBy(row)}`, row.createdAt, images && imageCountText(images)];
  return `- ${row.id} (${facts.filter(Boolean).join(', ')}):\n  ${row.content.trim().replace(/\n/g, '\n  ')}`;
}

/**
 * The queue's part of the answer; empty when nothing is queued. Every message is
 * whole: nothing else the agent reads has the text of one not sent yet.
 */
export function describeQueue(rows: QueueRow[], paused: boolean): string {
  if (rows.length === 0) return '';
  const state = paused ? ' (the queue is PAUSED: they wait until the owner resumes it)' : '';
  return [
    `queued messages, not sent to the agent yet: ${rows.length}${state}`,
    ...rows.map(describeRow),
  ].join('\n');
}
