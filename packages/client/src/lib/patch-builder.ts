/**
 * Build a valid unified-diff patch from a raw diff string and a set of selected line indices.
 *
 * This is used for partial (line-level) staging à la GitHub Desktop:
 * the user selects individual add/del lines, and we construct a patch
 * that `git apply --cached` can consume.
 *
 * Selected lines = lines the user wants to stage.
 * Non-selected add lines become context (removed from patch).
 * Non-selected del lines become context (kept as-is in patch).
 */

export interface ParsedDiffLine {
  /** Index within the flat parsed array (used as selection key) */
  index: number;
  type: 'add' | 'del' | 'ctx' | 'hunk-header';
  text: string;
  /** Original raw line from the diff (with +/- prefix) */
  raw: string;
  /** The file's last line, which does not end with a newline. */
  noNewline?: boolean;
  /** Which hunk (0-based) this line belongs to */
  hunkIndex: number;
}

export interface ParsedHunk {
  /** The full @@ ... @@ header line */
  header: string;
  lines: ParsedDiffLine[];
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

export interface ParsedFileDiff {
  /** The raw header lines (diff --git, index, ---, +++) */
  headerLines: string[];
  hunks: ParsedHunk[];
  allLines: ParsedDiffLine[];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

const LINE_TYPES = new Map<string, ParsedDiffLine['type']>([
  ['+', 'add'],
  ['-', 'del'],
]);

/** A hunk's line: its sign, and the text after it. */
function parseHunkLine(line: string): Pick<ParsedDiffLine, 'type' | 'text' | 'raw'> {
  const type = LINE_TYPES.get(line.charAt(0)) ?? 'ctx';
  const hasSign = type !== 'ctx' || line.startsWith(' ');
  return { type, text: hasSign ? line.substring(1) : line, raw: line };
}

/**
 * Parse a raw unified diff into structured hunks and lines.
 */
export function parseRawDiff(rawDiff: string): ParsedFileDiff {
  // The newline that ends the diff starts no line of its own.
  const lines = rawDiff.replace(/\n$/, '').split('\n');
  const headerLines: string[] = [];
  const hunks: ParsedHunk[] = [];
  const allLines: ParsedDiffLine[] = [];
  let lineIdx = 0;
  let currentHunk: ParsedHunk | null = null;
  let hunkIndex = -1;
  let inHeader = true;

  for (const line of lines) {
    const hunkMatch = HUNK_RE.exec(line);

    if (hunkMatch) {
      inHeader = false;
      hunkIndex++;
      currentHunk = {
        header: line,
        lines: [],
        oldStart: parseInt(hunkMatch[1], 10),
        oldCount: hunkMatch[2] != null ? parseInt(hunkMatch[2], 10) : 1,
        newStart: parseInt(hunkMatch[3], 10),
        newCount: hunkMatch[4] != null ? parseInt(hunkMatch[4], 10) : 1,
      };
      hunks.push(currentHunk);
      continue;
    }

    if (inHeader) {
      headerLines.push(line);
      continue;
    }

    if (!currentHunk) continue;

    // "\ No newline at end of file" is about the line before it.
    if (line.startsWith('\\')) {
      const last = currentHunk.lines.at(-1);
      if (last) last.noNewline = true;
      continue;
    }

    const parsed: ParsedDiffLine = { index: lineIdx++, ...parseHunkLine(line), hunkIndex };

    currentHunk.lines.push(parsed);
    allLines.push(parsed);
  }

  return { headerLines, hunks, allLines };
}

/**
 * The file header for a part of its changes. A deletion of some lines deletes no
 * file: git refuses a "deleted file" patch that leaves content behind.
 */
function partialHeader(headerLines: string[]): string[] {
  if (!headerLines.some((line) => line.startsWith('deleted file mode'))) return headerLines;
  const oldPath = headerLines.find((line) => line.startsWith('--- '));
  return headerLines.flatMap((line) => {
    if (line.startsWith('deleted file mode') || line.startsWith('index ')) return [];
    if (line === '+++ /dev/null' && oldPath) return [oldPath.replace(/^--- ("?)a\//, '+++ $1b/')];
    return [line];
  });
}

interface PatchLine {
  prefix: ' ' | '+' | '-';
  line: ParsedDiffLine;
}

/** The hunk with only the selected changes: the rest of what it adds is left out, the rest of what it deletes stays. */
function selectedLines(hunk: ParsedHunk, selectedIndices: Set<number>): PatchLine[] {
  return hunk.lines.flatMap((line): PatchLine[] => {
    if (line.type === 'ctx') return [{ prefix: ' ', line }];
    const selected = selectedIndices.has(line.index);
    if (line.type === 'del') return [{ prefix: selected ? '-' : ' ', line }];
    return selected ? [{ prefix: '+', line }] : [];
  });
}

const NO_NEWLINE = '\\ No newline at end of file';

/** The text of the patch lines, with git's marker after a last line that has no newline. */
function patchText(lines: PatchLine[]): string[] {
  const lastKept = lines.findLastIndex(({ prefix }) => prefix !== '-');
  return lines.flatMap(({ prefix, line }, i) => {
    const text = prefix + line.text;
    if (!line.noNewline) return [text];
    // It stays, but is no longer the last line: it gets the newline it lacked.
    if (prefix === ' ' && i < lastKept) return ['-' + line.text, NO_NEWLINE, '+' + line.text];
    return [text, NO_NEWLINE];
  });
}

/** git names the line before the hunk when that side of it is empty. */
const startOf = (start: number, count: number) => (count === 0 ? start - 1 : start);

/**
 * Build a patch string from the parsed diff, including only selected lines.
 *
 * @param parsed - The parsed file diff
 * @param selectedIndices - Set of line indices that are "selected" (to be staged)
 * @returns the patch, or '' when no change is selected
 */
export function buildPatchFromSelection(
  parsed: ParsedFileDiff,
  selectedIndices: Set<number>,
): string {
  const changeable = getChangeableIndices(parsed);
  const everything = [...changeable].every((index) => selectedIndices.has(index));
  const body: string[] = [];
  let shift = 0;

  for (const hunk of parsed.hunks) {
    const lines = selectedLines(hunk, selectedIndices);
    if (lines.every(({ prefix }) => prefix === ' ')) continue;

    const oldCount = lines.filter(({ prefix }) => prefix !== '+').length;
    const newCount = lines.filter(({ prefix }) => prefix !== '-').length;
    // Diffs carry context, so a hunk with no old line is one of an empty file.
    const oldStart = hunk.oldCount === 0 ? 1 : hunk.oldStart;
    body.push(
      `@@ -${startOf(oldStart, oldCount)},${oldCount} +${startOf(oldStart + shift, newCount)},${newCount} @@`,
      ...patchText(lines),
    );
    shift += newCount - oldCount;
  }
  if (body.length === 0) return '';

  const header = everything ? parsed.headerLines : partialHeader(parsed.headerLines);
  return [...header, ...body].join('\n') + '\n';
}

/**
 * Get all changeable (add/del) line indices from a parsed diff.
 */
export function getChangeableIndices(parsed: ParsedFileDiff): Set<number> {
  const indices = new Set<number>();
  for (const line of parsed.allLines) {
    if (line.type === 'add' || line.type === 'del') {
      indices.add(line.index);
    }
  }
  return indices;
}
