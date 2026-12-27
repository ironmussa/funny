/** The end of a message whose last line holds the end of some JSON, `\n` written as two characters, and a fence. */
const ESCAPED_LAST_FENCE = /([}\]])(?:\\n)+(`{3,})\s*$/;

/**
 * An agent's message with its last json block closed. An agent that writes its
 * JSON on one line sometimes escapes the line break before the closing fence
 * too (`…}\n` and the backticks on the same line), which leaves the block open.
 */
export function closeLastJsonFence(message: string): string {
  return message.replace(ESCAPED_LAST_FENCE, '$1\n$2');
}
