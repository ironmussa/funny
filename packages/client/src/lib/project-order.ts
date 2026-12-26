/** What the order needs of a project. */
interface NamedProject {
  id: string;
  name: string;
}

/**
 * Compares two projects of the thread list: the ones the user placed (`order`)
 * first, in that order, then the others by name.
 */
export function compareByProjectOrder(
  order: readonly string[],
): (a: NamedProject, b: NamedProject) => number {
  const places = new Map(order.map((id, index) => [id, index]));
  const placeOf = ({ id }: NamedProject) => places.get(id) ?? order.length;
  return (a, b) =>
    placeOf(a) - placeOf(b) ||
    a.name.localeCompare(b.name, undefined, { numeric: true }) ||
    // Two projects with one name keep their places too.
    a.id.localeCompare(b.id);
}

/**
 * The order after dropping `movedId` on the top or bottom half of `targetId`.
 * It names every project, also the ones the project filter hides now, so they
 * keep their places.
 */
export function orderAfterDrop(
  projects: readonly NamedProject[],
  order: readonly string[],
  drop: { movedId: string; targetId: string; edge: 'top' | 'bottom' },
): readonly string[] {
  const ids = projects.toSorted(compareByProjectOrder(order)).map(({ id }) => id);
  const rest = ids.filter((id) => id !== drop.movedId);
  const target = rest.indexOf(drop.targetId);
  if (target === -1 || rest.length === ids.length) return order;
  return rest.toSpliced(drop.edge === 'top' ? target : target + 1, 0, drop.movedId);
}
