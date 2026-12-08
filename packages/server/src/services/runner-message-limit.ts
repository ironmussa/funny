/** Messages `data:get_thread_with_messages` loads when the runner names no limit. */
export const DEFAULT_RUNNER_MESSAGE_LIMIT = 200;
/** The most messages one `data:get_thread_with_messages` loads. */
export const MAX_RUNNER_MESSAGE_LIMIT = 1_000;

/**
 * The message window a runner's `data:get_thread_with_messages` loads. Never
 * the whole thread: one long thread's messages and tool calls (with their full
 * input and output) are tens of megabytes held at once. A runner that needs
 * more pages through `data:get_thread_messages`.
 */
export function runnerMessageLimit(requested: number | undefined): number {
  if (requested === undefined || requested <= 0) return DEFAULT_RUNNER_MESSAGE_LIMIT;
  return Math.min(Math.floor(requested), MAX_RUNNER_MESSAGE_LIMIT) || 1;
}
