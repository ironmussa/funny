/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Whether the likely paths of two issues overlap (change factory-agent-roles):
 * what holds a queued run while another one changes the same files, and what
 * asks its triage again when the base changed them meanwhile. Pure.
 */

const WILDCARD = /[*?[{]/;

/** More alternatives than this in one glob's braces: it is taken to overlap. */
const MAX_BRACE_ALTERNATIVES = 64;

/** The globs `glob` stands for once its braces are written out, or null when there are too many. */
function expandBraces(glob: string): string[] | null {
  const pending = [glob];
  const done: string[] = [];
  while (pending.length > 0) {
    const next = pending.pop()!;
    const close = next.indexOf('}');
    const open = close < 0 ? -1 : next.lastIndexOf('{', close);
    if (open < 0) {
      done.push(next);
    } else {
      for (const option of next.slice(open + 1, close).split(',')) {
        pending.push(next.slice(0, open) + option + next.slice(close + 1));
      }
    }
    if (pending.length + done.length > MAX_BRACE_ALTERNATIVES) return null;
  }
  return done;
}

/**
 * Whether two sequences with "any run" items may stand for a common sequence:
 * a run (`isRun`) takes any number of the other side's items, any other item
 * pairs with one the other side's `pairs` accepts. Used for the characters of
 * a segment (`*`) and for the segments of a path (`**`).
 */
function sequencesMeet<T>(
  a: readonly T[],
  b: readonly T[],
  isRun: (item: T) => boolean,
  pairs: (x: T, y: T) => boolean,
): boolean {
  const seen = new Map<number, boolean>();
  const meet = (i: number, j: number): boolean => {
    const key = i * (b.length + 1) + j;
    const known = seen.get(key);
    if (known !== undefined) return known;
    const x = a[i];
    const y = b[j];
    let answer: boolean;
    if (x !== undefined && isRun(x)) {
      answer = meet(i + 1, j) || (y !== undefined && meet(i, j + 1));
    } else if (y !== undefined && isRun(y)) {
      answer = meet(i, j + 1) || (x !== undefined && meet(i + 1, j));
    } else if (x === undefined || y === undefined) {
      answer = x === undefined && y === undefined;
    } else {
      answer = pairs(x, y) && meet(i + 1, j + 1);
    }
    seen.set(key, answer);
    return answer;
  };
  return meet(0, 0);
}

/** The characters of a segment; a character class reads as `?` (it errs toward overlap). */
function segmentChars(segment: string): string[] {
  return [...segment.replace(/\[[^\]]*\]/g, '?').replace(/\*+/g, '*')];
}

/** Whether two path segments may match a common name: `*` and `?` stay inside the segment. */
function segmentsMeet(a: string, b: string): boolean {
  if (a === b) return true;
  return sequencesMeet(
    segmentChars(a),
    segmentChars(b),
    (char) => char === '*',
    (x, y) => x === y || x === '?' || y === '?',
  );
}

/** A last segment that names a file: it has an extension (`.github` has none). */
const FILE_NAME = /[^/.]\.[^/.]+$/;

/**
 * A glob's segments. A path without wildcards and without an extension may be
 * a directory, so it also stands for what is under it.
 */
function segmentsOf(glob: string): string[] {
  const segments = glob.split('/').filter((segment) => segment !== '' && segment !== '.');
  return WILDCARD.test(glob) || FILE_NAME.test(glob) ? segments : [...segments, '**'];
}

/**
 * Whether two globs may match a common path, segment by segment: `*` and `?`
 * do not cross a `/`, `**` does, and a path without wildcards or extension is
 * itself or a directory. So `services/*stage*.ts` does not overlap `services/factory/**`,
 * which a comparison of the parts before the first wildcard said it did (and
 * held runs that shared no file). A character class and too many brace
 * alternatives err toward overlap: the hold it decides is soft.
 */
export function globsOverlap(a: string, b: string): boolean {
  const left = expandBraces(a);
  const right = expandBraces(b);
  if (!left || !right) return true;
  return left.some((x) =>
    right.some((y) =>
      sequencesMeet(segmentsOf(x), segmentsOf(y), (segment) => segment === '**', segmentsMeet),
    ),
  );
}

/**
 * The issues of `others` whose paths overlap `paths`, in order, without
 * repeats. A path matched by one of `ignoredPaths` (the factory's
 * `overlapIgnoredPaths`, translations by default) counts on neither side.
 */
export function overlappingIssues(
  paths: readonly string[],
  others: ReadonlyArray<{ issue: number; paths: readonly string[] }>,
  ignoredPaths: readonly string[] = [],
): number[] {
  const counts = (path: string) => !ignoredPaths.some((glob) => globMatches(glob, path));
  const mine = paths.filter(counts);
  const hit = others.flatMap((other) =>
    other.paths.filter(counts).some((theirs) => mine.some((path) => globsOverlap(path, theirs)))
      ? [other.issue]
      : [],
  );
  return [...new Set(hit)];
}

/**
 * Whether `path` (a path or a likely-path glob, matched as text) matches
 * `glob`; a glob that cannot be compiled matches nothing.
 */
function globMatches(glob: string, path: string): boolean {
  try {
    return new Bun.Glob(glob).match(path);
  } catch {
    return false;
  }
}
