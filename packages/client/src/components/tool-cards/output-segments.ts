/**
 * Splits the output of chained commands (`cat a.md; bun x --json; sed … b.ts`)
 * into segments of one language each. The output does not say where a command's
 * text ends, so the cuts follow the content: a JSON block and a diff are told
 * exactly, lists and tables are plain, and the rest is guessed. A wrong guess
 * only colors a line: the segments always join back into the same text.
 */

import type { OutputMarker } from './command-parts';

export interface OutputSegment {
  text: string;
  /** null: plain text. */
  language: string | null;
}

/** A segment, or a text whose language is still to be guessed. */
export type OutputPiece = OutputSegment & { guess: boolean };

/** Guesses a text's language; 'plaintext' when it is not sure. */
export type DetectLanguage = (text: string, hints: readonly string[]) => Promise<string>;

const MIN_LIST_LINES = 3;
const MIN_TABLE_ROWS = 2;
/** More paragraphs than this are not worth asking the model one by one. */
const MAX_PARAGRAPHS = 40;

const FENCE = /^\s*```/;
const JSON_START = /^(?:\{\s*(?:["}]|$)|\[\s*(?:["[{\]\d-]|true|false|null|$))/;
const DIFF_START = /^diff --git /;
const DIFF_LINE =
  /^(?:diff --git |index |--- |\+\+\+ |@@ |[ +\-\\]|new file|deleted file|old mode|new mode|similarity |rename |copy |Binary files )/;
const LIST_LINE = /^[\w@.][\w@.+-]*\/?$/;
const LONG_LISTING = /^(?:[-dlcbps][-rwxsStT]{9}|total \d+$)/;
const COMMENT = /^\s*(?:\*|\/\/|#|--)/;
const CODE_PUNCTUATION = /[;{}()=`|]/;
/** The first line of a file, when it follows a line that did not end a statement. */
const FILE_START =
  /^(?:\/\*\*|#!\/|<\?xml|<!doctype|import\s[^.]*?['"{*]|package\s+\w+;?$|---$|#\s\S)/i;
/** Markdown the model misses in a short text: a heading, a list, bold, a link, a front matter. */
const MARKDOWN =
  /^(?:```|#{1,6} \S|[-*] \S|\d+\. \S|> \S|\|.*\|$|---\n\w+:)|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(/m;
const STATEMENT = /^(?:import\s|\/\/|\/?\*|#|@|"use |'use )|[,;{}()[\]>:]$/;

function toLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function isTableRow(line: string): boolean {
  if (LONG_LISTING.test(line)) return true;
  if (COMMENT.test(line) || CODE_PUNCTUATION.test(line)) return false;
  return line.trim().split(/\s{2,}/).length >= 3;
}

/** How many lines from `start` on pass `test`. */
function runLength(lines: readonly string[], start: number, test: (line: string) => boolean) {
  let end = start;
  while (end < lines.length && test(lines[end].trimEnd())) end++;
  return end - start;
}

/** How many JSON brackets a line leaves open (negative when it closes more). */
function openBrackets(line: string): number {
  const code = line.replace(/"(?:\\.|[^"\\])*"/g, '');
  return code.replace(/[^{[]/g, '').length - code.replace(/[^}\]]/g, '').length;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** How many lines the JSON object or array that starts on this line takes; 0 when none does. */
function jsonLength(lines: readonly string[], start: number): number {
  if (!JSON_START.test(lines[start])) return 0;
  let depth = 0;
  for (let end = start; end < lines.length; end++) {
    depth += openBrackets(lines[end]);
    if (depth <= 0) return isJson(lines.slice(start, end + 1).join('')) ? end + 1 - start : 0;
  }
  return 0;
}

/** How many lines a fenced code block takes, 0 when none opens here or it never closes. */
function fenceLength(lines: readonly string[], start: number): number {
  if (!FENCE.test(lines[start])) return 0;
  for (let i = start + 1; i < lines.length; i++) {
    if (FENCE.test(lines[i])) return i + 1 - start;
  }
  return 0;
}

function isMarker(line: string, markers: readonly OutputMarker[]): boolean {
  const text = line.trim();
  return markers.some((marker) =>
    marker.prefix ? text.startsWith(marker.text) : text === marker.text,
  );
}

/** The block of a known kind that starts on this line. */
function knownBlock(
  lines: readonly string[],
  start: number,
  markers: readonly OutputMarker[],
): { length: number; language: string | null } | null {
  if (isMarker(lines[start], markers)) return { length: 1, language: null };
  const json = jsonLength(lines, start);
  if (json > 0) return { length: json, language: 'json' };
  if (DIFF_START.test(lines[start])) {
    const isDiffLine = (line: string) => DIFF_LINE.test(line) && !isMarker(line, markers);
    return { length: runLength(lines, start, isDiffLine), language: 'diff' };
  }
  const list = runLength(lines, start, (line) => LIST_LINE.test(line));
  if (list >= MIN_LIST_LINES) return { length: list, language: null };
  const table = runLength(lines, start, isTableRow);
  return table >= MIN_TABLE_ROWS ? { length: table, language: null } : null;
}

/** A file that starts right under another command's last line. */
function startsFile(lines: readonly string[], index: number): boolean {
  const previous = lines[index - 1]?.trim();
  return !!previous && FILE_START.test(lines[index].trimEnd()) && !STATEMENT.test(previous);
}

/** Cuts an output where its content changes for certain. */
export function splitOutput(output: string, markers: readonly OutputMarker[]): OutputPiece[] {
  const lines = toLines(output);
  const pieces: OutputPiece[] = [];
  let text = '';
  const finish = () => {
    if (text) pieces.push({ text, language: null, guess: text.trim() !== '' });
    text = '';
  };
  let i = 0;
  while (i < lines.length) {
    const fence = fenceLength(lines, i);
    const block = fence > 0 ? null : knownBlock(lines, i, markers);
    const length = block?.length ?? Math.max(fence, 1);
    const chunk = lines.slice(i, i + length).join('');
    if (block) {
      finish();
      pieces.push({ text: chunk, language: block.language, guess: false });
    } else {
      if (startsFile(lines, i)) finish();
      text += chunk;
    }
    i += length;
  }
  finish();
  return pieces;
}

/** Paragraphs with the blank lines after them; a fenced block is never cut. */
function toParagraphs(text: string): string[] {
  const lines = toLines(text);
  const paragraphs: string[] = [];
  let current = '';
  let blank = false;
  let i = 0;
  while (i < lines.length) {
    const length = Math.max(fenceLength(lines, i), 1);
    const isBlank = lines[i].trim() === '';
    if (blank && !isBlank && current.trim()) {
      paragraphs.push(current);
      current = '';
    }
    current += lines.slice(i, i + length).join('');
    blank = isBlank;
    i += length;
  }
  if (current) paragraphs.push(current);
  return paragraphs;
}

/** Joins neighbours of one language, so a grammar sees as much as it can. */
export function mergeSegments(segments: readonly OutputSegment[]): OutputSegment[] {
  const merged: OutputSegment[] = [];
  for (const { text, language } of segments) {
    const last = merged.at(-1);
    // Blank lines belong to whatever comes before them.
    if (last && (last.language === language || !text.trim())) last.text += text;
    else merged.push({ text, language });
  }
  return merged;
}

/**
 * A plain paragraph between two of one language is part of that file, and so is
 * the header (a comment, a front matter) that opens it.
 */
function fillGaps(segments: readonly OutputSegment[]): OutputSegment[] {
  let before: string | null = null;
  return segments.map((segment, i) => {
    if (segment.language) {
      before = segment.language;
      return segment;
    }
    const after = segments.slice(i + 1).find((next) => next.language)?.language ?? null;
    const opens = i === 0 && FILE_START.test(segment.text.split('\n', 1)[0]);
    if (!opens && before !== after) return segment;
    before = after;
    return { ...segment, language: after };
  });
}

/**
 * The languages of a text that may hold the end of one command's output and the
 * start of the next. Only the `hinted` ones count: the model names some
 * language even for a log, and nothing the commands print is written in it.
 */
async function guessSegments(
  text: string,
  hints: readonly string[],
  hinted: ReadonlySet<string>,
  detect: DetectLanguage,
): Promise<OutputSegment[]> {
  const guess = async (part: string): Promise<string | null> => {
    const language = await detect(part, hints);
    return hinted.has(language) ? language : null;
  };
  const byParagraph = async (): Promise<OutputSegment[]> => {
    const paragraphs = toParagraphs(text);
    if (paragraphs.length > MAX_PARAGRAPHS) return [];
    const segments = await Promise.all(
      paragraphs.map(async (paragraph): Promise<OutputSegment> => {
        const markdown = hinted.has('markdown') && MARKDOWN.test(paragraph) ? 'markdown' : null;
        return { text: paragraph, language: (await guess(paragraph)) ?? markdown };
      }),
    );
    return fillGaps(segments);
  };

  if (hinted.size === 0) return [{ text, language: null }];
  // With files of several languages, one answer for the whole text hides the rest.
  const segments = hinted.size > 1 ? await byParagraph() : [];
  if (new Set(segments.flatMap((segment) => segment.language ?? [])).size > 1) return segments;
  const language = await guess(text);
  if (language) return [{ text, language }];
  const parts = hinted.size > 1 ? segments : await byParagraph();
  return parts.length > 0 ? parts : [{ text, language: null }];
}

/** Gives every piece still to be guessed its language. */
export async function resolveSegments(
  pieces: readonly OutputPiece[],
  hints: readonly string[],
  hintLanguages: readonly string[],
  detect: DetectLanguage,
): Promise<OutputSegment[]> {
  const hinted = new Set(hintLanguages);
  const resolved = await Promise.all(
    pieces.map((piece) =>
      piece.guess ? guessSegments(piece.text, hints, hinted, detect) : Promise.resolve([piece]),
    ),
  );
  return mergeSegments(resolved.flat());
}
