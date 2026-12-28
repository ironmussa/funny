import { afterEach, describe, expect, test } from 'bun:test';

import { parseRoute } from '@/hooks/route-parser';
import {
  addedProjectPath,
  decideProjectScopeSync,
  pathForPick,
  pickLeavesOutPage,
  pickWithCreatedThread,
  projectsOf,
  sameProjects,
  scopedViewOf,
  scopedViewPath,
  showsScope,
  withProjects,
} from '@/lib/project-scope';
import { sidebarThreadFilter, useSidebarProjectStore } from '@/stores/sidebar-project-store';

describe('scopedViewPath', () => {
  test('every project: the view path alone', () => {
    expect(scopedViewPath('/factory', null)).toBe('/factory');
    expect(scopedViewPath('/factory', [])).toBe('/factory');
  });

  test('the picked projects go in the query, one or several', () => {
    expect(scopedViewPath('/kanban', 'p1')).toBe('/kanban?projects=p1');
    expect(scopedViewPath('/inbox/automations', ['p1', 'p2'])).toBe(
      '/inbox/automations?projects=p1%2Cp2',
    );
  });

  test('keeps the view query', () => {
    expect(scopedViewPath('/list?sort=updated', 'p1')).toBe('/list?sort=updated&projects=p1');
  });
});

describe('showsScope', () => {
  test.each(['/grid', '/', '/projects/p1', '/projects/p1/threads/t1', '/acme/grid'])(
    '%s shows the scope in its URL',
    (path) => expect(showsScope(parseRoute(path))).toBe(true),
  );

  test.each([
    '/kanban',
    '/scratch/t1',
    '/projects/p1/settings/general',
    '/projects/p1/workflows',
    '/preferences/general',
  ])('%s does not', (path) => expect(showsScope(parseRoute(path))).toBe(false));
});

describe('scopedViewOf', () => {
  test.each([
    ['/kanban', '/kanban'],
    ['/factory', '/factory'],
    ['/inbox', '/inbox'],
    ['/inbox/automations', '/inbox/automations'],
    ['/list', '/list'],
    ['/analytics', '/analytics'],
    ['/acme/kanban', '/kanban'],
    // The older form, with the project in the path, until it is rewritten.
    ['/projects/p1/kanban', '/kanban'],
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

describe('the projects of a query', () => {
  test('?projects= names them, without repeats or empty ids', () => {
    expect(projectsOf('?projects=p1,p2')).toEqual(['p1', 'p2']);
    expect(projectsOf('?projects=p1,,p1')).toEqual(['p1']);
    expect(projectsOf('?left=factory')).toEqual([]);
  });

  test('the older ?project= counts when ?projects= is absent', () => {
    expect(projectsOf('?project=p1')).toEqual(['p1']);
    expect(projectsOf('?project=p1,p2')).toEqual(['p1', 'p2']);
    expect(projectsOf('?project=p1&projects=p2')).toEqual(['p2']);
  });

  test('writing them removes the older form and keeps the other parameters', () => {
    expect(withProjects('?project=p1&left=factory', ['p2'])).toBe('?left=factory&projects=p2');
    expect(withProjects('?projects=p1&status=failed', [])).toBe('?status=failed');
    expect(withProjects('?projects=p1', [])).toBe('');
  });

  test('two scopes are the same in any order', () => {
    expect(sameProjects(['p1', 'p2'], ['p2', 'p1'])).toBe(true);
    expect(sameProjects(['p1'], ['p1', 'p2'])).toBe(false);
    expect(sameProjects([], [])).toBe(true);
  });
});

describe('the pick after creating a thread', () => {
  test('a project outside the pick is added, keeping the others', () => {
    expect(pickWithCreatedThread(['p1'], 'p2')).toEqual(['p1', 'p2']);
  });

  test('a project already picked, or every project picked: unchanged', () => {
    expect(pickWithCreatedThread(['p1', 'p2'], 'p2')).toBeNull();
    expect(pickWithCreatedThread([], 'p2')).toBeNull();
  });
});

describe('a pick that leaves out the open page', () => {
  test('is one only for a page of a project that is not picked', () => {
    const thread = parseRoute('/projects/p1/threads/t1');
    expect(pickLeavesOutPage(thread, ['p2'])).toBe(true);
    expect(pickLeavesOutPage(thread, ['p1', 'p2'])).toBe(false);
    expect(pickLeavesOutPage(thread, [])).toBe(false);
    expect(pickLeavesOutPage(parseRoute('/grid'), ['p2'])).toBe(false);
  });

  test('a thread beside a board goes back to the board, for the pick', () => {
    expect(pathForPick('/projects/p1/threads/t1', '?left=factory&panel=review', ['p2'])).toBe(
      '/factory?projects=p2',
    );
    expect(pathForPick('/projects/p1/threads/t1', '?left=kanban', ['p2', 'p3'])).toBe(
      '/kanban?projects=p2%2Cp3',
    );
  });

  test("one picked project shows the same page of that project, or the project's own", () => {
    expect(pathForPick('/projects/p1/workflows', '', ['p2'])).toBe('/projects/p2/workflows');
    expect(pathForPick('/projects/p1/settings/secrets', '', ['p2'])).toBe(
      '/projects/p2/settings/secrets',
    );
    expect(pathForPick('/projects/p1/designs/d1', '', ['p2'])).toBe('/projects/p2/designs');
    expect(pathForPick('/projects/p1/threads/t1', '', ['p2'])).toBe('/projects/p2');
  });

  test('several picked projects, with no board open, go to the start', () => {
    expect(pathForPick('/projects/p1/threads/t1', '', ['p2', 'p3'])).toBe('/');
    // The workflows ask which of them.
    expect(pathForPick('/projects/p1/workflows', '', ['p2', 'p3'])).toBe('/workflows');
  });
});

describe('useSidebarProjectStore', () => {
  afterEach(() => useSidebarProjectStore.getState().setProjectIds([]));

  test('remembers the picked projects on the device', () => {
    useSidebarProjectStore.getState().setProjectIds(['p1', 'p2']);
    expect(useSidebarProjectStore.getState().projectIds).toEqual(['p1', 'p2']);
    expect(localStorage.getItem('funny:sidebar-projects')).toBe('p1,p2');
  });

  test('the one project is named only when exactly one is picked', () => {
    useSidebarProjectStore.getState().setProjectId('p1');
    expect(useSidebarProjectStore.getState().projectId).toBe('p1');
    useSidebarProjectStore.getState().setProjectIds(['p1', 'p2']);
    expect(useSidebarProjectStore.getState().projectId).toBeNull();
  });

  test('forgets them when every project is picked', () => {
    useSidebarProjectStore.getState().setProjectId('p1');
    useSidebarProjectStore.getState().setProjectId(null);
    expect(useSidebarProjectStore.getState().projectIds).toEqual([]);
    expect(localStorage.getItem('funny:sidebar-projects')).toBeNull();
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
      storedProjectIds: [],
      knownProjectIds: known,
      ...over,
    });

  test('a project just added becomes the scope, whatever was picked', () => {
    const at = addedProjectPath('p2');
    const queryAt = at.indexOf('?');
    const [path, search] = [at.slice(0, queryAt), at.slice(queryAt)];
    expect(at).toBe('/projects/p2?projects=p2');
    expect(decide(path, search)).toEqual({ storedProjectIds: ['p2'] });
    expect(decide(path, search, { storedProjectIds: ['p1'] })).toEqual({
      storedProjectIds: ['p2'],
    });
  });

  describe('on a scoped view', () => {
    test('the query is the scope, one project or several', () => {
      expect(decide('/kanban', '?projects=p1')).toEqual({ storedProjectIds: ['p1'] });
      expect(decide('/factory', '?projects=p1,p2&status=failed')).toEqual({
        storedProjectIds: ['p1', 'p2'],
      });
    });

    test('no project in the query is every project, whatever was remembered', () => {
      expect(decide('/kanban', '', { storedProjectIds: ['p1'] })).toEqual({ storedProjectIds: [] });
    });

    test('a scope already remembered is not written again', () => {
      expect(decide('/kanban', '?projects=p2,p1', { storedProjectIds: ['p1', 'p2'] })).toEqual({});
    });

    test('the older path form is rewritten to the query', () => {
      expect(decide('/projects/p1/kanban', '?highlight=t1')).toEqual({
        storedProjectIds: ['p1'],
        redirect: { path: '/kanban', search: '?highlight=t1&projects=p1' },
      });
    });

    test('an old ?project= link is rewritten, keeping the other parameters', () => {
      expect(decide('/factory', '?project=p2&status=failed')).toEqual({
        storedProjectIds: ['p2'],
        redirect: { path: '/factory', search: '?status=failed&projects=p2' },
      });
      expect(decide('/factory', '?project=p1,p2')).toEqual({
        storedProjectIds: ['p1', 'p2'],
        redirect: { path: '/factory', search: '?projects=p1%2Cp2' },
      });
    });

    test('a path project wins over a leftover ?project=', () => {
      expect(decide('/projects/p1/list', '?project=p2')).toEqual({
        storedProjectIds: ['p1'],
        redirect: { path: '/list', search: '?projects=p1' },
      });
    });

    test('an unknown project is dropped from the link', () => {
      expect(decide('/projects/gone/inbox/automations', '')).toEqual({
        redirect: { path: '/inbox/automations', search: '' },
      });
      expect(decide('/kanban', '?projects=gone,p1')).toEqual({
        storedProjectIds: ['p1'],
        redirect: { path: '/kanban', search: '?projects=p1' },
      });
    });

    test('waits for the projects to load', () => {
      expect(decide('/projects/p1/kanban', '?project=p2', { knownProjectIds: null })).toEqual({});
    });

    test('the list of quick chats keeps the remembered projects', () => {
      expect(decide('/list', '?scratch=1', { storedProjectIds: ['p1'] })).toEqual({});
    });
  });

  describe('on the threads and grid views', () => {
    test('a link without projects shows the remembered ones', () => {
      expect(decide('/grid', '', { storedProjectIds: ['p1', 'p2'] })).toEqual({
        redirect: { path: null, search: '?projects=p1%2Cp2' },
      });
      expect(
        decide('/projects/p1/threads/t1', '?left=factory', { storedProjectIds: ['p1', 'p2'] }),
      ).toEqual({ redirect: { path: null, search: '?left=factory&projects=p1%2Cp2' } });
    });

    test('with every project picked, the link names none', () => {
      expect(decide('/grid', '')).toEqual({});
      expect(decide('/projects/p2/threads/t1', '')).toEqual({});
      expect(decide('/', '')).toEqual({});
    });

    test('a link that names projects sets the pick', () => {
      expect(decide('/grid', '?projects=p1%2Cp2', { storedProjectIds: ['p2'] })).toEqual({
        storedProjectIds: ['p1', 'p2'],
      });
      expect(decide('/projects/p1/threads/t1', '?projects=p1%2Cp2')).toEqual({
        storedProjectIds: ['p1', 'p2'],
      });
    });

    test('a link already showing the pick is left alone', () => {
      expect(
        decide('/projects/p1/threads/t1', '?projects=p1%2Cp2', { storedProjectIds: ['p2', 'p1'] }),
      ).toEqual({});
    });

    test('an old ?project= and unknown projects are rewritten', () => {
      expect(decide('/grid', '?project=p1')).toEqual({
        storedProjectIds: ['p1'],
        redirect: { path: null, search: '?projects=p1' },
      });
      expect(decide('/grid', '?projects=gone,p1')).toEqual({
        storedProjectIds: ['p1'],
        redirect: { path: null, search: '?projects=p1' },
      });
    });

    test('entering a project the pick leaves out moves the pick to it', () => {
      expect(decide('/projects/p2/threads/t1', '', { storedProjectIds: ['p1'] })).toEqual({
        storedProjectIds: ['p2'],
        redirect: { path: null, search: '?projects=p2' },
      });
      expect(decide('/projects/p2', '?projects=p1')).toEqual({
        storedProjectIds: ['p2'],
        redirect: { path: null, search: '?projects=p2' },
      });
    });

    test('a pick changed while staying in the same project is kept', () => {
      expect(
        decide('/projects/p2/threads/t1', '?panel=review&projects=p1', {
          storedProjectIds: ['p1'],
          previousPathProjectId: 'p2',
        }),
      ).toEqual({});
    });

    test('an unknown path project does not become the pick', () => {
      expect(
        decide('/projects/gone/threads/t1', '?projects=p1', { storedProjectIds: ['p1'] }),
      ).toEqual({});
    });

    test('waits for the projects to load', () => {
      expect(decide('/grid', '?projects=p1', { knownProjectIds: null })).toEqual({});
    });
  });

  describe('anywhere else', () => {
    test('the remembered projects stay and the URL is left alone', () => {
      expect(decide('/scratch/t1', '', { storedProjectIds: ['p1'] })).toEqual({});
      expect(decide('/projects/p1/settings/general', '', { storedProjectIds: ['p1'] })).toEqual({});
    });

    test('the URL carries no scope, in either form', () => {
      expect(decide('/scratch/t1', '?project=p1')).toEqual({
        redirect: { path: null, search: '' },
      });
      expect(decide('/projects/p1/settings/general', '?projects=p1,p2')).toEqual({
        redirect: { path: null, search: '' },
      });
    });

    test("entering a project's settings that the pick leaves out moves the pick to it", () => {
      expect(decide('/projects/p2/settings/general', '', { storedProjectIds: ['p1'] })).toEqual({
        storedProjectIds: ['p2'],
      });
    });
  });
});

describe('sidebarThreadFilter', () => {
  test('nothing picked: every project and the scratch pads', () => {
    expect(sidebarThreadFilter([], false)).toEqual({ showProjects: true, showScratch: true });
  });

  test('projects picked without the scratch pads hide them', () => {
    expect(sidebarThreadFilter(['p1'], false)).toEqual({ showProjects: true, showScratch: false });
  });

  test('the scratch pads alone: no project', () => {
    expect(sidebarThreadFilter([], true)).toEqual({ showProjects: false, showScratch: true });
  });

  test('projects and the scratch pads: both', () => {
    expect(sidebarThreadFilter(['p1'], true)).toEqual({ showProjects: true, showScratch: true });
  });
});
