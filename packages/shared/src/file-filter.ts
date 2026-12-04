/**
 * The Files dock's filter box: one matcher for the runner (which filters the
 * whole listing before the limit) and the browser (which filters at once what
 * the pane already has), so both keep the same files.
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

/** The source for one character outside a `*` run, and the new brace depth. */
function charSource(glob: string, index: number, braceDepth: number): [string, number] {
  const char = glob[index];
  if (char === '?') return ['[^/]', braceDepth];
  if (char === '{' && glob.includes('}', index)) return ['(?:', braceDepth + 1];
  if (char === '}' && braceDepth > 0) return [')', braceDepth - 1];
  if (char === ',' && braceDepth > 0) return ['|', braceDepth];
  const special = REGEXP_SPECIAL.test(char) || char === '{' || char === '}';
  return [special ? `\\${char}` : char, braceDepth];
}

/** The regular expression source for the body of a glob. */
function globBodySource(glob: string): string {
  let source = '';
  let braceDepth = 0;
  let index = 0;
  while (index < glob.length) {
    let part: string;
    if (glob[index] === '*') {
      [part, index] = starSource(glob, index);
    } else {
      [part, braceDepth] = charSource(glob, index, braceDepth);
      index++;
    }
    source += part;
  }
  return source + ')'.repeat(braceDepth);
}

function globMatcher(glob: string, caseSensitive: boolean): (path: string) => boolean {
  const fromRoot = glob.startsWith('/');
  const underFolder = glob.endsWith('/');
  const body = globBodySource(fromRoot ? glob.slice(1) : glob);
  const source = `${fromRoot ? '^' : '(?:^|/)'}${body}${underFolder ? '.*' : ''}$`;
  const pattern = new RegExp(source, caseSensitive ? '' : 'i');
  return (path) => pattern.test(path);
}

function termMatcher(term: string, caseSensitive: boolean): (path: string) => boolean {
  if (GLOB_WILDCARD.test(term)) return globMatcher(term, caseSensitive);
  if (caseSensitive) return (path) => path.includes(term);
  const lower = term.toLowerCase();
  return (path) => path.toLowerCase().includes(lower);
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
  for (const raw of splitTerms(filter.replaceAll('\\', '/'))) {
    const negated = raw.startsWith('!') && raw.length > 1;
    const matcher = termMatcher(negated ? raw.slice(1).trim() : raw, caseSensitive);
    (negated ? exclude : include).push(matcher);
  }
  if (include.length === 0 && exclude.length === 0) return null;
  return (path) =>
    (include.length === 0 || include.some((matches) => matches(path))) &&
    !exclude.some((matches) => matches(path));
}
