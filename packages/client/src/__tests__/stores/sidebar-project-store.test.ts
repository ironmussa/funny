import { afterEach, describe, expect, test } from 'bun:test';

import { parseRoute } from '@/hooks/route-parser';
import {
  decideProjectScopeSync,
  legacyProjectOf,
  scopedViewOf,
  scopedViewPath,
  withoutLegacyProject,
} from '@/lib/project-scope';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

describe('scopedViewPath', () => {
  test('every project: the view path alone', () => {
    expect(scopedViewPath('/factory', null)).toBe('/factory');
  });

  test('one project: the project comes first in the path', () => {
    expect(scopedViewPath('/kanban', 'p1')).toBe('/projects/p1/kanban');
    expect(scopedViewPath('/inbox/automations', 'p1')).toBe('/projects/p1/inbox/automations');
  });

  test('keeps the view query', () => {
    expect(scopedViewPath('/list?sort=updated', 'p1')).toBe('/projects/p1/list?sort=updated');
  });
});

describe('scopedViewOf', () => {
  test.each([
    ['/kanban', '/kanban'],
    ['/projects/p1/kanban', '/kanban'],
    ['/projects/p1/factory', '/factory'],
    ['/projects/p1/inbox', '/inbox'],
    ['/projects/p1/inbox/automations', '/inbox/automations'],
    ['/projects/p1/list', '/list'],
    ['/projects/p1/analytics', '/analytics'],
    ['/acme/projects/p1/kanban', '/kanban'],
  ])('%s shows %s', (path, view) => {
    expect(scopedViewOf(parseRoute(path))).toBe(view as ReturnType<typeof scopedViewOf>);
  });

  test.each(['/projects/p1/threads/t1', '/projects/p1', '/grid', '/scratch/t1', '/'])(
    '%s is not a scoped view',
    (path) => {
      expect(scopedViewOf(parseRoute(path))).toBeNull();
    },
  );
});

describe('legacy ?project=', () => {
  test('a single id is the old form of the scope; a list is not', () => {
    expect(legacyProjectOf('?project=p1')).toBe('p1');
    expect(legacyProjectOf('?project=p1,p2')).toBeNull();
    expect(legacyProjectOf('?left=factory')).toBeNull();
  });

  test('only the single id is removed', () => {
    expect(withoutLegacyProject('?project=p1&left=factory')).toBe('?left=factory');
    expect(withoutLegacyProject('?project=p1')).toBe('');
    expect(withoutLegacyProject('?project=p1,p2')).toBe('?project=p1%2Cp2');
  });
});

describe('useSidebarProjectStore', () => {
  afterEach(() => useSidebarProjectStore.getState().setProjectId(null));

  test('remembers the picked project on the device', () => {
    useSidebarProjectStore.getState().setProjectId('p1');
    expect(useSidebarProjectStore.getState().projectId).toBe('p1');
    expect(localStorage.getItem('funny:sidebar-project')).toBe('p1');
  });

  test('forgets it when every project is picked', () => {
    useSidebarProjectStore.getState().setProjectId('p1');
    useSidebarProjectStore.getState().setProjectId(null);
    expect(localStorage.getItem('funny:sidebar-project')).toBeNull();
  });
});

describe('decideProjectScopeSync', () => {
  const known = new Set(['p1', 'p2']);
  const decide = (
    path: string,
    search: string,
    over: Partial<Parameters<typeof decideProjectScopeSync>[0]> = {},
  ) =>
    decideProjectScopeSync({
      route: parseRoute(path),
      search,
      previousPathProjectId: null,
      storedProjectId: null,
      knownProjectIds: known,
      ...over,
    });

  describe('on a scoped view', () => {
    test('the path project is the scope', () => {
      expect(decide('/projects/p1/kanban', '')).toEqual({ storedProjectId: 'p1' });
    });

    test('no project in the path is every project, whatever was remembered', () => {
      expect(decide('/kanban', '', { storedProjectId: 'p1' })).toEqual({ storedProjectId: null });
    });

    test('an old ?project= link is rewritten to the path, keeping the other parameters', () => {
      expect(decide('/factory', '?project=p2&status=failed')).toEqual({
        storedProjectId: 'p2',
        redirect: { path: '/projects/p2/factory', search: '?status=failed' },
      });
    });

    test('a path project wins over a leftover ?project=', () => {
      expect(decide('/projects/p1/list', '?project=p2')).toEqual({
        storedProjectId: 'p1',
        redirect: { path: '/projects/p1/list', search: '' },
      });
    });

    test('an unknown project falls back to every project', () => {
      expect(decide('/projects/gone/inbox/automations', '')).toEqual({
        storedProjectId: null,
        redirect: { path: '/inbox/automations', search: '' },
      });
      expect(decide('/kanban', '?project=gone')).toEqual({
        storedProjectId: null,
        redirect: { path: '/kanban', search: '' },
      });
    });

    test('waits for the projects to load', () => {
      expect(decide('/projects/p1/kanban', '?project=p2', { knownProjectIds: null })).toEqual({});
    });

    test("the factory's filter on several projects stays, as every project", () => {
      expect(decide('/factory', '?project=p1,p2', { storedProjectId: 'p1' })).toEqual({
        storedProjectId: null,
      });
    });

    test('the list of quick chats keeps the remembered project', () => {
      expect(decide('/list', '?scratch=1', { storedProjectId: 'p1' })).toEqual({});
    });
  });

  describe("on a project's own page", () => {
    test('never carries ?project=', () => {
      expect(decide('/projects/p1/threads/t1', '?project=p1&left=factory')).toEqual({
        redirect: { path: null, search: '?left=factory' },
      });
    });

    test('with a project picked, entering another project moves the pick', () => {
      expect(decide('/projects/p2/threads/t1', '', { storedProjectId: 'p1' })).toEqual({
        storedProjectId: 'p2',
      });
    });

    test('with every project picked, it stays so', () => {
      expect(decide('/projects/p2/threads/t1', '')).toEqual({});
    });

    test('a pick changed while staying in the same project is kept', () => {
      expect(
        decide('/projects/p2/threads/t1', '?panel=review', {
          storedProjectId: 'p1',
          previousPathProjectId: 'p2',
        }),
      ).toEqual({});
    });

    test('an unknown path project does not become the pick', () => {
      expect(decide('/projects/gone/threads/t1', '', { storedProjectId: 'p1' })).toEqual({});
    });
  });

  describe('anywhere else', () => {
    test('the remembered project stays and the URL is left alone', () => {
      expect(decide('/grid', '', { storedProjectId: 'p1' })).toEqual({});
    });

    test('an old ?project= is removed', () => {
      expect(decide('/grid', '?project=p1')).toEqual({ redirect: { path: null, search: '' } });
    });
  });
});
