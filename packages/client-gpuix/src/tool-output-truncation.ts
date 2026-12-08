/**
 * How a tool card shows an output the thread page holds truncated
 * (`@funny/shared/tool-output`): the head, a marker naming the omitted size,
 * and the tail; or the whole output once it was read through
 * `threads.toolCallOutput`. Same wording as the web client.
 */

import type { ToolCall } from '@funny/shared';
import {
  composeTruncatedOutput,
  formatOutputSize,
  isTruncatedToolOutput,
  omittedToolOutputChars,
} from '@funny/shared/tool-output';

/** The line between a truncated output's head and tail. */
export function toolOutputOmittedMarker(size: string): string {
  return `… ${size} omitted …`;
}

/**
 * The text a tool card shows: the whole output when it was loaded, else the
 * stored output (head, marker and tail when truncated), else the input while
 * the call runs.
 */
export function toolOutputDisplayText(toolCall: ToolCall, fullOutput?: string): string {
  if (fullOutput !== undefined) return fullOutput;
  return composeTruncatedOutput(toolCall, toolOutputOmittedMarker) ?? toolCall.input;
}

/** The notice beside "Show full output", or null when the output is not truncated. */
export function truncatedToolOutputNotice(toolCall: ToolCall): string | null {
  if (!isTruncatedToolOutput(toolCall)) return null;
  return `Output truncated: ${formatOutputSize(omittedToolOutputChars(toolCall))} not shown.`;
}
