/**
 * The path that opens a thread in funny's grid (`/threads?thread=<id>`, as the
 * client's `gridThreadPath`). The chat shows a Markdown link to it as a chip
 * that opens the thread, so the agent tools give it for every thread they name.
 */
export function threadLinkPath(threadId: string): string {
  return `/threads?thread=${encodeURIComponent(threadId)}`;
}
