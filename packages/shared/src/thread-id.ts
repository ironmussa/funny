/**
 * Thread ids: 21 characters from nanoid's URL-safe alphabet (126 random bits).
 *
 * The browser may choose a new thread's id (openspec `optimistic-thread-create`)
 * so a grid cell can show the thread under its final id from the send onwards.
 * Runners and the server mint ids in the same format, so nothing downstream
 * (branch suffixes, URLs, logs) depends on who chose one.
 *
 * Browser-safe: only `crypto.getRandomValues`.
 */

const ALPHABET = 'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';
const THREAD_ID_LENGTH = 21;
const THREAD_ID_PATTERN = /^[A-Za-z0-9_-]{21}$/;

/** A new random thread id. */
export function newThreadId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(THREAD_ID_LENGTH));
  let id = '';
  // 64 symbols: the low 6 bits of each byte pick one with no bias.
  for (const byte of bytes) id += ALPHABET[byte & 63];
  return id;
}

/** Whether `value` has the format of a thread id. */
export function isThreadId(value: unknown): value is string {
  return typeof value === 'string' && THREAD_ID_PATTERN.test(value);
}
