/**
 * Whether a tool card's header says what the call does (its command, file,
 * query, …) beside the tool's name. It informs while the call runs; a finished,
 * collapsed card shows only its name, so the conversation reads clean. An open
 * card shows it again, and so does a row without a name (inside an open group),
 * which would be blank otherwise. A sentence the agent wrote about its call (a
 * command's or a subagent's description) is not under this rule: the cards that
 * have one always show it. A card with nothing to open keeps it too: it would be
 * shown nowhere else.
 */
export function showsCallSummary({
  running = false,
  expanded,
  hideLabel = false,
  canExpand = true,
}: {
  running?: boolean;
  expanded: boolean;
  hideLabel?: boolean;
  canExpand?: boolean;
}): boolean {
  return running || expanded || hideLabel || !canExpand;
}
