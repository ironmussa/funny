/**
 * The one matcher of every box that filters files by path: the Files dock (on
 * the runner, which filters the whole listing before the limit, and in the
 * browser, which filters at once what the pane already has), the file lists of
 * a diff (changes, stash, commit, pull request), the test runner's, and a search
 * by file name whose query is a glob (`rankFilePaths`).
 *
 * A filter is a list of terms separated by commas. A file is kept when it
 * matches any term, and no term that starts with `!`:
 *
 * - a plain term is a substring of the path (`report`);
 * - a term with `*`, `?` or `{a,b}` is a glob. Without a `/` it is matched
 *   against the file name (`*.pdf`); with one, against the path from any
 *   folder (`docs/*.pdf`), or from the root when it starts with `/`. `*` and
 *   `?` stay inside one path segment, `**` crosses folders, and a trailing `/`
 *   means everything under that folder;
 * - `!term` leaves out what `term` matches (`*.py, !test_*`).
 *
 * Paths are relative POSIX paths, as the runner lists them.
 */

import { findTextSearchMatches, type TextSearchMatch } from './lib/text-search.js';

const REGEXP_SPECIAL = /[.+^$()|[\]\\]/;
const GLOB_WILDCARD = /[*?]|\{[^{}]*,[^{}]*\}/;

/** The terms of a filter: split on the commas that are not inside braces. */
function splitTerms(filter: string): string[] {
  const terms: string[] = [];
  let depth = 0;
  let current = '';
  const endTerm = () => {
    const term = current.trim();
    if (term !== '') terms.push(term);
    current = '';
  };
  for (const char of filter) {
    if (char === '{') depth++;
    if (char === '}' && depth > 0) depth--;
    if (char === ',' && depth === 0) endTerm();
    else current += char;
  }
  endTerm();
  return terms;
}

/** The source for the run of `*` at `index`, and the index after it. */
function starSource(glob: string, index: number): [string, number] {
  let end = index;
  while (glob[end] === '*') end++;
  if (end - index === 1) return ['[^/]*', end];
  // `**/` also matches no folder at all.
  if (glob[end] === '/') return ['(?:.*/)?', end + 1];
  return ['.*', end];
}

/**
 * The source for one character outside a `*` run, and the new brace depth. With
 * `capture`, a literal character is its own group, so a match says where it is.
 */
function charSource(
  glob: string,
  index: number,
  braceDepth: number,
  capture: boolean,
): [string, number] {
  const char = glob[index];
  if (char === '?') return ['[^/]', braceDepth];
  if (char === '{' && glob.includes('}', index)) return ['(?:', braceDepth + 1];
  if (char === '}' && braceDepth > 0) return [')', braceDepth - 1];
  if (char === ',' && braceDepth > 0) return ['|', braceDepth];
  const special = REGEXP_SPECIAL.test(char) || char === '{' || char === '}';
  const literal = special ? `\\${char}` : char;
  return [capture ? `(${literal})` : literal, braceDepth];
}

/** The regular expression source for the body of a glob. */
function globBodySource(glob: string, capture: boolean): string {
  let source = '';
  let braceDepth = 0;
  let index = 0;
  while (index < glob.length) {
    let part: string;
    if (glob[index] === '*') {
      [part, index] = starSource(glob, index);
    } else {
      [part, braceDepth] = charSource(glob, index, braceDepth, capture);
      index++;
    }
    source += part;
  }
  return source + ')'.repeat(braceDepth);
}

function globPattern(glob: string, caseSensitive: boolean, capture = false): RegExp {
  const fromRoot = glob.startsWith('/');
  const underFolder = glob.endsWith('/');
  const body = globBodySource(fromRoot ? glob.slice(1) : glob, capture);
  const source = `${fromRoot ? '^' : '(?:^|/)'}${body}${underFolder ? '.*' : ''}$`;
  return new RegExp(source, `${caseSensitive ? '' : 'i'}${capture ? 'd' : ''}`);
}

function termMatcher(term: string, caseSensitive: boolean): (path: string) => boolean {
  if (GLOB_WILDCARD.test(term)) {
    const pattern = globPattern(term, caseSensitive);
    return (path) => pattern.test(path);
  }
  if (caseSensitive) return (path) => path.includes(term);
  const lower = term.toLowerCase();
  return (path) => path.toLowerCase().includes(lower);
}

/** The terms of a filter, each without its `!`. */
function parseFilter(filter: string): Array<{ term: string; negated: boolean }> {
  return splitTerms(filter.replaceAll('\\', '/')).map((raw) => {
    const negated = raw.startsWith('!') && raw.length > 1;
    return { term: negated ? raw.slice(1).trim() : raw, negated };
  });
}

/**
 * The test a filter applies to a path, or `null` for a blank filter (every
 * file is kept).
 */
export function createFileFilter(
  filter: string,
  caseSensitive: boolean,
): ((path: string) => boolean) | null {
  const include: Array<(path: string) => boolean> = [];
  const exclude: Array<(path: string) => boolean> = [];
  for (const { term, negated } of parseFilter(filter)) {
    (negated ? exclude : include).push(termMatcher(term, caseSensitive));
  }
  if (include.length === 0 && exclude.length === 0) return null;
  return (path) =>
    (include.length === 0 || include.some((matches) => matches(path))) &&
    !exclude.some((matches) => matches(path));
}

/** The items whose path a filter keeps, in their order; all of them for a blank filter. */
export function filterByPath<T>(
  items: T[],
  filter: string,
  caseSensitive: boolean,
  pathOf: (item: T) => string,
): T[] {
  const matches = createFileFilter(filter, caseSensitive);
  return matches ? items.filter((item) => matches(pathOf(item))) : items;
}

/** Whether a filter has a wildcard (`*`, `?` or `{a,b}`), so it is not a name to match fuzzily. */
export function hasGlobWildcard(filter: string): boolean {
  return GLOB_WILDCARD.test(filter);
}

/** Where one term of a filter matches a path: for a glob, its literal characters. */
function termRanges(path: string, term: string): TextSearchMatch[] {
  if (!GLOB_WILDCARD.test(term)) return findTextSearchMatches(path, term);
  const groups = globPattern(term, false, true).exec(path)?.indices?.slice(1) ?? [];
  // A group of a `{a,b}` branch that was not taken has no position.
  return groups.filter((group) => group !== undefined).map(([start, end]) => ({ start, end }));
}

/**
 * The parts of a path to highlight for a filter: the text of its plain terms and
 * the literal characters of its globs (`.csv` for `*.csv`), as sorted ranges that
 * do not overlap. `from` gives those of the path's end from that offset, relative
 * to it (a file name shown without its folders).
 */
export function fileFilterRanges(path: string, filter: string, from = 0): TextSearchMatch[] {
  const found = parseFilter(filter)
    .filter(({ negated }) => !negated)
    .flatMap(({ term }) => termRanges(path, term))
    .filter(({ end }) => end > from)
    .map(({ start, end }) => ({ start: Math.max(start, from) - from, end: end - from }))
    .sort((a, b) => a.start - b.start);
  const merged: TextSearchMatch[] = [];
  for (const range of found) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push(range);
  }
  return merged;
}
