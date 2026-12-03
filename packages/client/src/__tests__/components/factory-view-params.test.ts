import { describe, expect, test } from 'bun:test';

import {
  applyFactoryViewPatch,
  filterParamsKey,
  parseFactoryViewParams,
} from '@/components/factory-board/factory-view-params';

describe('factory view search parameters', () => {
  test('reads the filters and ignores an unknown layout', () => {
    const filters = parseFactoryViewParams(
      new URLSearchParams(
        'projects=p1,p2&filterProjects=p2&status=failed&search=Slug&cs=1&active=1&view=grid',
      ),
    );
    expect([...filters.scopeProjectIds]).toEqual(['p1', 'p2']);
    expect([...filters.projectIds]).toEqual(['p2']);
    expect([...filters.states]).toEqual(['failed']);
    expect(filters.search).toBe('Slug');
    expect(filters.caseSensitive).toBe(true);
    expect(filters.activeOnly).toBe(true);
    expect(filters.layout).toBeNull();
  });

  test('writes a patch, drops empty filters and keeps other parameters', () => {
    const next = applyFactoryViewPatch(new URLSearchParams('run=r1&status=failed&active=1'), {
      states: new Set(),
      activeOnly: false,
      layout: 'board',
    });
    expect(next.toString()).toBe('run=r1&view=board');
  });

  // `projects` is the global project scope: the factory's project filter is
  // its own `filterProjects` parameter and never moves the scope.
  test('the project filter writes its own parameter and leaves the scope alone', () => {
    const next = applyFactoryViewPatch(new URLSearchParams('projects=p1'), {
      projectIds: new Set(['p1', 'p2']),
      activeOnly: true,
    });
    expect(next.get('projects')).toBe('p1');
    expect(next.get('filterProjects')).toBe('p1,p2');
    expect(applyFactoryViewPatch(next, { projectIds: new Set() }).has('filterProjects')).toBe(
      false,
    );
  });

  // openspec factory-lanes: the lane filter travels in the link like the others.
  test('reads and writes the lane filter, the no-lane value included', () => {
    const filters = parseFactoryViewParams(new URLSearchParams('lane=payments,~none'));
    expect([...filters.lanes]).toEqual(['payments', '~none']);
    const next = applyFactoryViewPatch(new URLSearchParams('lane=payments'), {
      lanes: new Set(['auth']),
    });
    expect(next.get('lane')).toBe('auth');
    expect(applyFactoryViewPatch(next, { lanes: new Set() }).has('lane')).toBe(false);
  });

  // Opening a thread beside the board changes the URL but not the filters; a
  // new key would build every card of the board again.
  test('the filter key ignores parameters that are not filters', () => {
    const board = filterParamsKey(new URLSearchParams('projects=p1&status=failed'), ['p1']);
    const beside = filterParamsKey(new URLSearchParams('left=factory&status=failed'), ['p1']);
    expect(beside).toBe(board);
    expect(filterParamsKey(new URLSearchParams('status=done'), ['p1'])).not.toBe(board);
  });
});
