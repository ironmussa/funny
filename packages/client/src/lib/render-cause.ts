/**
 * Why a measured surface rendered: the names of its inputs that changed since
 * its last commit. A component notes it in a layout effect (`useRenderCause`),
 * and the `RenderProfiler` around it, whose callback runs after the layout
 * effects inside it, takes it for the `ui.react_commit` it reports.
 */

/** What a render with no changed input is called: a state or context the caller does not list. */
const UNLISTED_CAUSE = 'unlisted';
/** At most this many names, so one busy commit cannot make a long attribute. */
const MAX_NAMES = 6;

const causes = new Map<string, string>();

/** The inputs whose identity changed, as one attribute value; null for `prev` is a mount. */
export function describeRenderCause<T extends object>(prev: T | null, next: T): string {
  if (!prev) return 'mount';
  const before = new Map(Object.entries(prev));
  const changed = Object.entries(next)
    .filter(([name, value]) => !Object.is(before.get(name), value))
    .map(([name]) => name);
  if (changed.length === 0) return UNLISTED_CAUSE;
  const more = changed.length - MAX_NAMES;
  const names = changed.slice(0, MAX_NAMES).join(',');
  return more > 0 ? `${names},+${more}` : names;
}

export function noteRenderCause(surface: string, cause: string): void {
  causes.set(surface, cause);
}

/** The cause noted for the commit being reported, forgotten once read. */
export function takeRenderCause(surface: string): string | undefined {
  const cause = causes.get(surface);
  causes.delete(surface);
  return cause;
}
