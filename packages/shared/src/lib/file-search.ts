import { filterByPath, hasGlobWildcard } from '../file-filter.js';

export interface FileSearchScore {
  score: number;
  indices: number[];
}

/**
 * Reconstruct display-only fuzzy match indices when the search backend does not
 * expose them. Prefer matches wholly inside the filename so a path match does
 * not produce a misleading partial filename highlight.
 */
export function fileSearchHighlightIndices(path: string, query: string): number[] {
  const normalizedPath = path.toLocaleLowerCase();
  const needle = Array.from(query.trim().toLocaleLowerCase())
    .filter((character) => !/\s/u.test(character))
    .join('');
  if (!needle) return [];

  const filenameStart = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1;
  const filenameMatch = fuzzyMatchIndices(normalizedPath.slice(filenameStart), needle);
  if (filenameMatch) return filenameMatch.map((index) => filenameStart + index);

  return fuzzyMatchIndices(normalizedPath, needle) ?? [];
}

function fuzzyMatchIndices(haystack: string, needle: string): number[] | null {
  const contiguousStart = haystack.indexOf(needle);
  if (contiguousStart !== -1) {
    return Array.from({ length: needle.length }, (_, index) => contiguousStart + index);
  }

  const indices: number[] = [];
  let cursor = 0;
  for (const character of needle) {
    const found = haystack.indexOf(character, cursor);
    if (found === -1) return null;
    indices.push(found);
    cursor = found + 1;
  }
  return indices;
}

export interface RankedFilePath extends FileSearchScore {
  path: string;
}

/**
 * The paths that match `query`, best first: the one ranking of every search by
 * file name (Ctrl+P and the `@` picker). Smart case: an uppercase letter in the
 * query makes it case-sensitive. A query with a wildcard (`*.csv`) is not fuzzy:
 * it keeps what the Files dock's filter keeps, shortest path first.
 */
export function rankFilePaths(paths: Iterable<string>, query: string): RankedFilePath[] {
  const needle = query.trim();
  const caseSensitive = needle !== needle.toLowerCase();
  return matchPaths(paths, needle, caseSensitive).sort(
    (a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path),
  );
}

function matchPaths(
  paths: Iterable<string>,
  needle: string,
  caseSensitive: boolean,
): RankedFilePath[] {
  if (hasGlobWildcard(needle)) {
    return filterByPath([...paths], needle, caseSensitive, (path) => path).map((path) => ({
      path,
      score: 0,
      indices: [],
    }));
  }
  const matches: RankedFilePath[] = [];
  for (const path of paths) {
    const score = scoreFilePath(path, needle, caseSensitive);
    if (score) matches.push({ path, ...score });
  }
  return matches;
}

/** Score one repository-relative path, or null when it does not match. */
export function scoreFilePath(
  path: string,
  query: string,
  caseSensitive: boolean,
): FileSearchScore | null {
  if (query.length === 0) return { score: 0, indices: [] };

  const haystack = caseSensitive ? path : path.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const latest = latestIndices(haystack, needle);
  if (!latest) return null;

  // A letter of a parent directory must not hide a better match in the filename.
  const filenameStart = path.lastIndexOf('/') + 1;
  const starts = filenameStart > 0 && latest[0] >= filenameStart ? [0, filenameStart] : [0];
  let best: FileSearchScore | null = null;
  for (const start of starts) {
    const indices = alignQuery({ path, haystack, needle, latest, filenameStart, start });
    const score = scoreIndices(path, indices, filenameStart, caseSensitive);
    if (!best || score > best.score) best = { score, indices };
  }
  return best;
}

/**
 * The last position each query character can take with the rest of the query
 * still matching after it; null when the characters do not appear in order.
 */
function latestIndices(haystack: string, needle: string): number[] | null {
  const latest: number[] = [];
  let end = haystack.length;
  for (let needleIndex = needle.length - 1; needleIndex >= 0; needleIndex -= 1) {
    end = end === 0 ? -1 : haystack.lastIndexOf(needle[needleIndex], end - 1);
    if (end === -1) return null;
    latest[needleIndex] = end;
  }
  return latest;
}

interface QueryAlignment {
  /** The path as written: its capitals mark word starts. */
  path: string;
  haystack: string;
  needle: string;
  latest: number[];
  filenameStart: number;
  start: number;
}

/** Give each query character a position, preferring runs and word starts. */
function alignQuery(alignment: QueryAlignment): number[] {
  const { path, haystack, needle, latest, filenameStart, start } = alignment;
  const indices: number[] = [];
  let position = start;
  for (let needleIndex = 0; needleIndex < needle.length; needleIndex += 1) {
    const character = needle[needleIndex];
    let picked = haystack.indexOf(character, position);
    const continuesRun = needleIndex > 0 && picked === position;
    if (!continuesRun) {
      let candidate = picked;
      while (candidate !== -1 && candidate <= latest[needleIndex]) {
        if (isWordStart(path, candidate, filenameStart)) {
          picked = candidate;
          break;
        }
        candidate = haystack.indexOf(character, candidate + 1);
      }
    }
    indices.push(picked);
    position = picked + 1;
  }
  return indices;
}

function scoreIndices(
  path: string,
  indices: number[],
  filenameStart: number,
  caseSensitive: boolean,
): number {
  let score = 0;
  for (let index = 0; index < indices.length; index += 1) {
    const matchIndex = indices[index];
    score += 16;
    if (matchIndex >= filenameStart) score += 8;
    if (isWordStart(path, matchIndex, filenameStart)) score += 24;
    if (index > 0 && indices[index - 1] === matchIndex - 1) score += 16;
    if (caseSensitive) score += 4;
  }

  const span = indices[indices.length - 1] - indices[0] + 1;
  score -= (span - indices.length) * 2;
  if (indices[0] === filenameStart) {
    score += 32;
    if (span === indices.length) score += 64;
  }
  return score - Math.floor(path.length / 32);
}

function isWordStart(value: string, index: number, filenameStart: number): boolean {
  if (index === 0 || index === filenameStart) return true;
  const previous = value.charCodeAt(index - 1);
  const current = value.charCodeAt(index);

  if (
    previous === 47 ||
    previous === 92 ||
    previous === 95 ||
    previous === 45 ||
    previous === 46 ||
    previous === 32
  ) {
    return true;
  }
  return previous >= 97 && previous <= 122 && current >= 65 && current <= 90;
}
