export type PromptBlock =
  | { type: 'text'; text: string }
  | { type: 'item'; marker: string; text: string; indent: number }
  /** A fenced block, as it is written, its fences included. */
  | { type: 'code'; text: string };

const FENCE = /^\s*(`{3,}|~{3,})/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
/** A title, a quote or a table row: a line of its own. */
const OWN_LINE = /^\s*(#{1,6}\s|>|\|)/;

/** How many lines the fenced block that starts at `start` takes: to its close, or to the end. */
function fencedLines(lines: string[], start: number, fence: string): number {
  const close = lines.findIndex((line, index) => {
    const text = line.trim();
    return (
      index > start && text.length >= fence.length && text === (fence[0] ?? '').repeat(text.length)
    );
  });
  return (close === -1 ? lines.length : close + 1) - start;
}

/**
 * A prompt in the blocks a member reads before turning an automation on. It is not
 * Markdown: a renderer hides comments, link targets and images, and nothing the agent
 * is told may be hidden here. Only the line breaks inside a paragraph change.
 */
export function promptBlocks(prompt: string): PromptBlock[] {
  const lines = prompt.split(/\r?\n/);
  const blocks: PromptBlock[] = [];
  /** The paragraph or item the next line goes on with. */
  let open: Exclude<PromptBlock, { type: 'code' }> | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const fence = FENCE.exec(line)?.[1];
    const item = ITEM.exec(line);
    if (fence) {
      const count = fencedLines(lines, index, fence);
      blocks.push({ type: 'code', text: lines.slice(index, index + count).join('\n') });
      index += count - 1;
      open = null;
    } else if (!line.trim()) {
      open = null;
    } else if (item) {
      const [, indent = '', marker = '', text = ''] = item;
      open = { type: 'item', marker, text, indent: indent.length };
      blocks.push(open);
    } else if (OWN_LINE.test(line)) {
      blocks.push({ type: 'text', text: line.trim() });
      open = null;
    } else if (open) {
      open.text += ` ${line.trim()}`;
    } else {
      open = { type: 'text', text: line.trim() };
      blocks.push(open);
    }
  }
  return blocks;
}
