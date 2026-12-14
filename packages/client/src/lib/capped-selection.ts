/**
 * A list selection that takes at most `max` items (what one bulk request
 * accepts), shared by the Issues and Pull Requests tabs.
 */

/** Adds or removes `n`; past `max` a checkbox adds nothing. */
export function toggleCapped(current: number[], n: number, max: number): number[] {
  if (current.includes(n)) return current.filter((x) => x !== n);
  return current.length < max ? [...current, n] : current;
}

/** The select-all checkbox: checked once every selectable item (up to `max`) is selected. */
export function selectAllState(
  count: number,
  selectable: number,
  max: number,
): 'unchecked' | 'checked' | 'indeterminate' {
  if (count === 0) return 'unchecked';
  return count >= Math.min(selectable, max) ? 'checked' : 'indeterminate';
}
