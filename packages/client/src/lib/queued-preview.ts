import { cleanThreadTitle } from '@funny/shared/thread-title';

/** Marks at the start of a line: a heading, a quote, a list item or a task box. */
const LINE_MARKS = /^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)+/;
const FENCE = /^\s*(?:`{3,}|~{3,})/;
const RULE = /^\s*(?:[-*_]\s*){3,}$/;

/**
 * A line without its Markdown marks. Code spans keep what they hold as it is,
 * and a lone `_` or `*` stays: it is part of a name (`snake_case`) or a glob.
 */
function withoutInlineMarks(line: string): string {
  return line
    .split(/(`+[^`]+`+)/)
    .map((part) =>
      part.startsWith('`')
        ? part.replace(/^`+|`+$/g, '')
        : part
            .replace(/!?\[([^\]]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, '$1')
            .replace(/(\*\*|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
            .replace(/(?<=^|[\s([{"'~*_])(__|[*_])(?=[^\s*_])(.+?)(?<=[^\s*_])\1(?![\w*])/g, '$2')
            // The marks of a span that holds code: `**`x`**` is split at the code.
            .replace(/\*\*|~~/g, ''),
    )
    .join('');
}

/**
 * A queued message as plain text: no attachment block and no Markdown marks.
 * Its lines are kept; a one-line preview lets CSS join them.
 */
export function queuedPreview(content: string): string {
  let inFence = false;
  const lines: string[] = [];
  for (const line of cleanThreadTitle(content).displayTitle.split('\n')) {
    if (FENCE.test(line)) inFence = !inFence;
    else if (inFence) lines.push(line);
    else if (!RULE.test(line)) lines.push(withoutInlineMarks(line.replace(LINE_MARKS, '')));
  }
  return lines.join('\n').trim() || content;
}

/** `ids` with `movedId` put before or after `targetId`; `ids` itself when nothing moves. */
export function idsAfterMove(
  ids: string[],
  move: { movedId: string; targetId: string; edge: 'top' | 'bottom' },
): string[] {
  const rest = ids.filter((id) => id !== move.movedId);
  const target = rest.indexOf(move.targetId);
  if (target === -1 || rest.length === ids.length) return ids;
  const moved = rest.toSpliced(move.edge === 'top' ? target : target + 1, 0, move.movedId);
  return moved.every((id, index) => id === ids[index]) ? ids : moved;
}
