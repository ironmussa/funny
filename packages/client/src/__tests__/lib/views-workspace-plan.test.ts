import { describe, expect, test } from 'bun:test';

import { type ViewDef, viewDef } from '@/lib/views/registry';
import {
  locationBelongsToView,
  planViewEntry,
  restoredLocation,
  type ViewEntry,
} from '@/lib/views/workspace-plan';

/** The factory with a default tool (no view of the app has one now). */
const WITH_DEFAULT = { ...viewDef('factory'), defaultTools: ['lanes'] } as ViewDef;

const entry = (patch: Partial<ViewEntry>): ViewEntry => ({
  from: viewDef('threads'),
  to: WITH_DEFAULT,
  saved: undefined,
  fromSwitcher: true,
  atHome: true,
  location: '/factory',
  open: [],
  pickedProjectIds: [],
  ...patch,
});

/** The default tools, already shown: a workspace saved after a first visit. */
const SHOWN = ['lanes'] as const;

describe('planViewEntry', () => {
  describe('a default tool opens', () => {
    test('on a first visit, from the switcher or a link', () => {
      expect(planViewEntry(entry({})).openTools).toEqual(['lanes']);
      expect(planViewEntry(entry({ fromSwitcher: false })).openTools).toEqual(['lanes']);
    });

    test('on a workspace saved before the view had defaults, once', () => {
      const plan = planViewEntry(entry({ saved: { location: '/factory', tools: ['changes'] } }));
      expect(plan.openTools).toEqual(['changes', 'lanes']);
      expect(plan.closeTools).toEqual([]);
    });

    test('not again once shown: closing them is remembered', () => {
      const saved = { location: '/factory', tools: [], defaults: ['lanes'] as const };
      expect(planViewEntry(entry({ saved })).openTools).toEqual([]);
      expect(planViewEntry(entry({ saved, open: ['lanes'] })).closeTools).toEqual(['lanes']);
    });

    test('another board has none, and closes them on entry', () => {
      const plan = planViewEntry(
        entry({ to: viewDef('kanban'), location: '/kanban', open: ['lanes'] }),
      );
      expect(plan.openTools).toEqual([]);
      expect(plan.closeTools).toEqual(['lanes']);
    });
  });

  // Regression: choosing the kanban brought back the thread open beside it, and
  // the board only showed on a second click.
  test('leave the factory and come back: the board, with its tools', () => {
    const plan = planViewEntry(
      entry({
        saved: {
          location: '/projects/p/threads/t?left=factory',
          tools: ['changes', 'terminal'],
          defaults: SHOWN,
        },
        open: ['tests'],
      }),
    );
    expect(plan).toEqual({
      openTools: ['changes', 'terminal'],
      closeTools: ['tests'],
    });
  });

  test('a tool the next view does not accept closes on the first visit', () => {
    const plan = planViewEntry(
      entry({ to: viewDef('kanban'), location: '/kanban', open: ['changes', 'tests'] }),
    );
    expect(plan).toEqual({ openTools: [], closeTools: ['tests'] });
  });

  test('a saved tool the view does not accept is not restored (unified-tool-workbench)', () => {
    const plan = planViewEntry(
      entry({
        saved: { location: '/factory', tools: ['stash', 'changes', 'files'], defaults: SHOWN },
      }),
    );
    expect(plan.openTools).toEqual(['changes', 'files']);
  });

  test('the tests come back in the threads view', () => {
    const plan = planViewEntry(
      entry({
        from: viewDef('factory'),
        to: viewDef('threads'),
        saved: { location: '/projects/p/threads/t', tools: ['tests'] },
        location: '/',
        open: [],
      }),
    );
    expect(plan.openTools).toEqual(['tests']);
    // The switcher navigated there already (restoredLocation): the entry does not move again.
    expect(plan.navigateTo).toBeUndefined();
    expect(
      restoredLocation(
        viewDef('threads'),
        { location: '/projects/p/threads/t', tools: [] },
        '/',
        [],
      ),
    ).toBe('/projects/p/threads/t');
  });

  test('each view keeps its own docks', () => {
    const plan = planViewEntry(
      entry({
        from: viewDef('factory'),
        to: viewDef('threads'),
        saved: { location: '/', tools: [] },
        location: '/',
        open: ['changes'],
      }),
    );
    expect(plan).toEqual({ openTools: [], closeTools: ['changes'] });
  });

  test('a link wins over the saved state', () => {
    const plan = planViewEntry(
      entry({
        fromSwitcher: false,
        atHome: false,
        saved: {
          location: '/projects/p/threads/a?left=factory',
          tools: ['changes'],
          defaults: SHOWN,
        },
        location: '/projects/p/threads/b?left=factory&panel=files',
        open: ['files', 'tests'],
      }),
    );
    expect(plan).toEqual({ openTools: [], closeTools: ['tests'] });
  });

  test('back from a single view restores the docks, and the location only at home', () => {
    const saved = { location: '/projects/p/threads/t', tools: ['changes', 'terminal'] as const };
    const home = planViewEntry(
      entry({
        from: viewDef('analytics'),
        to: viewDef('threads'),
        fromSwitcher: false,
        atHome: true,
        saved,
        location: '/',
        open: ['changes'],
      }),
    );
    expect(home.navigateTo).toBe('/projects/p/threads/t');
    expect(home.openTools).toEqual(['terminal']);

    const link = planViewEntry(
      entry({
        from: viewDef('analytics'),
        to: viewDef('threads'),
        fromSwitcher: false,
        atHome: false,
        saved,
        location: '/projects/p/threads/other',
        open: [],
      }),
    );
    expect(link.navigateTo).toBeUndefined();
    expect(link.openTools).toEqual(['changes', 'terminal']);
  });

  test('a run that was open beside the inbox does not come back: the inbox opens', () => {
    const saved = { location: '/inbox?run=r1', tools: [] };
    expect(restoredLocation(viewDef('inbox'), saved, '/inbox', [])).toBeNull();
  });

  test('a single view changes nothing', () => {
    expect(planViewEntry(entry({ to: viewDef('analytics'), open: ['changes'] }))).toEqual({
      openTools: [],
      closeTools: [],
    });
  });

  describe('restoredLocation keeps the project scope the view is entered with', () => {
    const saved = (location: string) => ({ location, tools: [] });
    const factory = viewDef('factory');

    test('a board saved for every project does not undo the picked project', () => {
      expect(restoredLocation(factory, saved('/factory'), '/projects/p/factory', [])).toBeNull();
    });

    test('a thread of another project is not restored over the picked project', () => {
      expect(
        restoredLocation(
          factory,
          saved('/projects/q/threads/t?left=factory'),
          '/projects/p/factory',
          [],
        ),
      ).toBeNull();
    });

    test('a thread of the picked project does not come back either: the board opens', () => {
      expect(
        restoredLocation(
          factory,
          saved('/projects/p/threads/t?left=factory'),
          '/projects/p/factory',
          [],
        ),
      ).toBeNull();
    });

    test('a board saved for one project does not narrow every project', () => {
      expect(restoredLocation(factory, saved('/projects/p/factory'), '/factory', [])).toBeNull();
    });

    test('a board saved for the same projects comes back with its query', () => {
      expect(
        restoredLocation(factory, saved('/factory?projects=p&run=r1'), '/factory?projects=p', []),
      ).toBe('/factory?projects=p&run=r1');
    });

    // Regression: the filter changed in the inbox went back to the older one on
    // returning to the threads, whose saved URL still named it.
    test('the threads and the grid come back with the projects picked now', () => {
      const grid = viewDef('grid');
      const left = saved('/threads?thread=t1&projects=p');
      expect(restoredLocation(grid, left, '/threads', ['q'])).toBe('/threads?thread=t1&projects=q');
      expect(restoredLocation(grid, left, '/threads', [])).toBe('/threads?thread=t1');
      expect(restoredLocation(grid, left, '/threads?projects=r', ['q'])).toBe(
        '/threads?thread=t1&projects=r',
      );
    });

    test('a thread of a project the pick leaves out does not come back', () => {
      const threads = viewDef('threads');
      const left = saved('/projects/p/threads/t?projects=p');
      expect(restoredLocation(threads, left, '/', ['q'])).toBeNull();
      expect(restoredLocation(threads, left, '/', ['p', 'q'])).toBe(
        '/projects/p/threads/t?projects=p%2Cq',
      );
    });

    test('the docks come back even when the location does not', () => {
      const plan = planViewEntry(
        entry({
          location: '/projects/p/factory',
          saved: { ...saved('/factory'), tools: ['changes'], defaults: SHOWN },
        }),
      );
      expect(plan.openTools).toEqual(['changes']);
    });
  });
});

// Regression: leaving the inbox saved the next URL (`/analytics`, or the thread
// the user went back to) as the inbox's location, since the inbox flag was
// still set in the first render of that URL; entering the inbox again went there.
describe('locationBelongsToView', () => {
  test('a URL that names a single view belongs to no composed view', () => {
    for (const url of [
      '/analytics?projects=p1',
      // Regression: back from the search view went to it again.
      '/list?origin=user&projects=p1',
      '/projects/p1/list',
      '/projects/p1/workflows',
      '/preferences/general',
    ]) {
      expect(locationBelongsToView('inbox', url)).toBe(false);
      expect(locationBelongsToView('threads', url)).toBe(false);
    }
  });

  test("a board's route belongs only to that board", () => {
    expect(locationBelongsToView('inbox', '/inbox')).toBe(true);
    expect(locationBelongsToView('inbox', '/kanban?projects=p1')).toBe(false);
    expect(locationBelongsToView('threads', '/kanban')).toBe(false);
    expect(locationBelongsToView('grid', '/threads?projects=p1')).toBe(true);
    expect(locationBelongsToView('grid', '/grid')).toBe(true);
  });

  // Regression: a grid workspace saved at the threads start page was restored
  // on entering the grid, so `/threads` jumped to `/?projects=…`.
  test('the grid lives only at its own route', () => {
    expect(locationBelongsToView('grid', '/?projects=p1')).toBe(false);
    expect(locationBelongsToView('grid', '/projects/p1/threads/t1')).toBe(false);
  });

  test('a thread belongs to a board only when opened from it', () => {
    expect(locationBelongsToView('inbox', '/projects/p1/threads/t1')).toBe(false);
    expect(locationBelongsToView('inbox', '/projects/p1/threads/t1?left=inbox')).toBe(true);
    expect(locationBelongsToView('threads', '/projects/p1/threads/t1?left=inbox')).toBe(false);
  });

  test('a thread belongs to the view it is open in', () => {
    expect(locationBelongsToView('threads', '/projects/p1/threads/t1')).toBe(true);
    expect(locationBelongsToView('factory', '/projects/p1/threads/t1?left=factory')).toBe(true);
  });
});
