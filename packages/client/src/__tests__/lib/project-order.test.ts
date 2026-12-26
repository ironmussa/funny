import { describe, expect, test } from 'bun:test';

import { compareByProjectOrder, orderAfterDrop } from '@/lib/project-order';

const projects = ['d', 'b', 'a', 'c'].map((id) => ({ id, name: `Project ${id}` }));
const sorted = (order: string[]) =>
  projects.toSorted(compareByProjectOrder(order)).map(({ id }) => id);

describe('project order', () => {
  test('by name until the user moves one', () => {
    expect(sorted([])).toEqual(['a', 'b', 'c', 'd']);
  });

  test('the placed ones first; a new project goes after them, by name', () => {
    expect(sorted(['d', 'b'])).toEqual(['d', 'b', 'a', 'c']);
  });

  test('a drop lands above or below its target, and names every project', () => {
    const drop = (movedId: string, targetId: string, edge: 'top' | 'bottom') =>
      orderAfterDrop(projects, [], { movedId, targetId, edge });
    expect(drop('d', 'b', 'top')).toEqual(['a', 'd', 'b', 'c']);
    expect(drop('a', 'c', 'bottom')).toEqual(['b', 'c', 'a', 'd']);
  });

  test('a drop on or of an unknown project changes nothing', () => {
    const order = ['b', 'a'];
    expect(orderAfterDrop(projects, order, { movedId: 'a', targetId: 'x', edge: 'top' })).toBe(
      order,
    );
    expect(orderAfterDrop(projects, order, { movedId: 'x', targetId: 'a', edge: 'top' })).toBe(
      order,
    );
  });
});
