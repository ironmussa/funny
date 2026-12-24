/**
 * Whether a tool card's header says what the call does (its command, file,
 * query, …) beside the tool's name. It informs while the call runs; a finished,
 * collapsed card shows only its name, so the conversation reads clean. An open
 * card shows it again, and so does a row without a name (inside an open group),
 * which would be blank otherwise.
 */
export function showsCallSummary({
  running = false,
  expanded,
  hideLabel = false,
}: {
  running?: boolean;
  expanded: boolean;
  hideLabel?: boolean;
}): boolean {
  return running || expanded || hideLabel;
}
