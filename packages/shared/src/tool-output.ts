/**
 * Tool-call output truncation, shared by the server's thread reads (which
 * project the same head and tail in SQL, `message-repository/rows.ts`) and the
 * client's payload store. A Read output is a whole file and a Bash output can
 * be megabytes: a thread view keeps only the start and the end of an output
 * above the threshold, and fetches the whole text when the user asks for it
 * (`threads.toolCallOutput`).
 *
 * Lengths are in characters (SQL `length` / `substr`, JS `String.length`).
 */

/** Outputs longer than this are kept as a head and a tail. */
export const TOOL_OUTPUT_TRUNCATE_THRESHOLD = 20_000;
/** Characters kept from the start of a truncated output. */
export const TOOL_OUTPUT_HEAD_CHARS = 16_000;
/** Characters kept from the end of a truncated output. */
export const TOOL_OUTPUT_TAIL_CHARS = 4_000;

/**
 * A shell command's output, in a thread the server sends, is cut much shorter:
 * the card is closed until somebody opens it, and these outputs are most of what
 * a long thread weighs. A card that opens one up to
 * `TOOL_OUTPUT_TRUNCATE_THRESHOLD` reads the whole text by itself. A live output
 * is not cut here: the client already has it.
 */
export const COMMAND_TOOL = 'Bash';
export const COMMAND_OUTPUT_TRUNCATE_THRESHOLD = 5_000;
/** The end is kept as long as the start: it says how the command finished. */
export const COMMAND_OUTPUT_HEAD_CHARS = 2_000;
export const COMMAND_OUTPUT_TAIL_CHARS = 2_000;

/** The output fields of a tool call, as the thread view stores them. */
export interface ToolOutputFields {
  /** The whole output, or only its start when truncated. */
  output?: string;
  /** Set when `output` is only the head: the output's last characters. */
  outputTail?: string;
  /** Set when the output was truncated. */
  outputTruncated?: boolean;
  /** The whole output's length, when truncated. */
  outputLength?: number;
}

/**
 * An output as the thread view keeps it: unchanged up to the threshold, else
 * its head, its tail and its length. Every field is set (undefined when not
 * truncated), so spreading it over a stored call replaces an older truncation.
 * Idempotent: a truncated output's head is under the threshold.
 */
export function truncateToolOutput(output: string | undefined): ToolOutputFields {
  if (output === undefined || output.length <= TOOL_OUTPUT_TRUNCATE_THRESHOLD) {
    return { output, outputTail: undefined, outputTruncated: undefined, outputLength: undefined };
  }
  return {
    output: output.slice(0, TOOL_OUTPUT_HEAD_CHARS),
    outputTail: output.slice(output.length - TOOL_OUTPUT_TAIL_CHARS),
    outputTruncated: true,
    outputLength: output.length,
  };
}

/** Characters left out between a truncated output's head and tail. */
export function omittedToolOutputChars(fields: ToolOutputFields): number {
  if (!fields.outputTruncated || fields.outputLength === undefined) return 0;
  const kept = (fields.output?.length ?? 0) + (fields.outputTail?.length ?? 0);
  return Math.max(0, fields.outputLength - kept);
}

/** A character count as a short size: `812 B`, `34 KB`, `2.1 MB` (characters ≈ bytes for logs and code). */
export function formatOutputSize(chars: number): string {
  if (chars < 1024) return `${chars} B`;
  if (chars < 1024 * 1024) return `${Math.round(chars / 1024)} KB`;
  return `${(chars / (1024 * 1024)).toFixed(1)} MB`;
}

/** Whether the stored fields are a truncated output (head and tail). */
export function isTruncatedToolOutput(fields: ToolOutputFields): boolean {
  return !!fields.outputTruncated && fields.outputTail !== undefined;
}

/**
 * The text a client shows for a truncated output: head, marker line, tail.
 * `marker` receives the omitted size (already formatted). An output that is
 * not truncated is returned as it is. Used by the web and native clients.
 */
export function composeTruncatedOutput(
  fields: ToolOutputFields,
  marker: (size: string) => string,
): string | undefined {
  if (!isTruncatedToolOutput(fields)) return fields.output;
  const size = formatOutputSize(omittedToolOutputChars(fields));
  const head = fields.output ?? '';
  const separatorBefore = head.endsWith('\n') ? '\n' : '\n\n';
  return `${head}${separatorBefore}${marker(size)}\n\n${fields.outputTail ?? ''}`;
}
